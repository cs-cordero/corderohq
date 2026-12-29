import * as cdk from "aws-cdk-lib";
import * as ecrAssets from "aws-cdk-lib/aws-ecr-assets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import type * as s3 from "aws-cdk-lib/aws-s3";
import * as ses from "aws-cdk-lib/aws-ses";
import * as sesActions from "aws-cdk-lib/aws-ses-actions";
import * as sns from "aws-cdk-lib/aws-sns";
import type { Construct } from "constructs";
import { addLambdaErrorAlarm } from "./alarms";
import type { Stage } from "./constants";
import { LAMBDA_ASSET_EXCLUDE, hsaMailDomain } from "./constants";

interface HsaReceiptsStackProps extends cdk.StackProps {
    readonly stage: Stage;
    readonly dataBucket: s3.IBucket;
    readonly inboundRuleSet: ses.IReceiptRuleSet;
    readonly rootZone: route53.IHostedZone;
    readonly alertTopic: sns.ITopic;
}

/**
 * The receipt processing of one stage. The receipt Lambda reads a receipt with Claude, makes the
 * PDF/A, and writes to the ledger. Two paths call it: SES for an email, and the HSA API for a web
 * upload. The render Lambda makes a PDF from an email body, if no attachment shows an expense.
 *
 * The SES rule goes into the shared rule set `corderohq-inbound` of PlatformStack. That rule set is
 * active only after the cutover, so email to a stage works only after that.
 *
 * Each stage gets its SES identity, its DKIM records, and its MX record here.
 *
 * AWS resources:
 * - SNS topic: hsa-notifications-{stage} (household results; the family subscribes by email)
 * - CloudWatch log group: /aws/lambda/hsa-receipt-archiver-{stage}
 * - Lambda function: hsa-receipt-archiver-{stage} (Python 3.13, Ghostscript bundled)
 * - Lambda event invoke config: no automatic retry of hsa-receipt-archiver-{stage}
 * - IAM policy: S3 read/write on the data bucket, SSM GetParameter on /hsa/{stage}/*, SNS Publish on
 *   the household topic and the alert topic, and Invoke on the render Lambda
 * - CloudWatch log group: /aws/lambda/hsa-email-renderer-{stage}
 * - Lambda function: hsa-email-renderer-{stage} (container image with Chromium, in the asset repository
 *   of the CDK bootstrap stack; no permission except its logs)
 * - CloudWatch alarm (prod stage only): hsa-receipt-archiver-prod-errors → shared alert topic
 * - SES receipt rule: hsa-receipts-{stage} in corderohq-inbound (receipts@{stage mail domain} → S3
 *   raw-emails/ + Lambda)
 * - S3 bucket policy statement (in the data stack): SES may write to raw-emails/
 * - Lambda permission: SES may invoke the receipt Lambda
 * - SES email identity: {stage mail domain} (Easy DKIM; RETAIN in prod)
 * - Route 53 CNAME records: the three DKIM records of {stage mail domain}
 * - Route 53 MX record: {stage mail domain} → inbound-smtp.us-east-1.amazonaws.com
 * - SSM parameter: /corderohq/deploy-marker/{stack name} (the git state of the last deploy; see
 *   deploy-marker.ts)
 */
export class HsaReceiptsStack extends cdk.Stack {
    readonly handler: lambda.Function;

    constructor(scope: Construct, id: string, props: HsaReceiptsStackProps) {
        super(scope, id, props);

        const { stage, dataBucket } = props;

        cdk.Tags.of(this).add("project", "hsa");
        cdk.Tags.of(this).add("stage", stage);

        // The messages that a household member reads: the receipt stored, the receipt not
        // eligible, and the receipt not accepted. Everything that needs a developer goes to the
        // shared alert topic.
        const notificationTopic = new sns.Topic(this, "NotificationTopic", {
            topicName: `hsa-notifications-${stage}`,
        });

        const renderer = this.createRenderer(stage);
        this.handler = this.createLambda(props, notificationTopic, renderer);

        // Alarms for the prod stage only. The dev Lambda fails often during development, and an
        // alarm on dev would make noise and hide a real one.
        if (stage === "prod") {
            addLambdaErrorAlarm(this, "ReceiptArchiverErrorAlarm", this.handler, props.alertTopic);
        }

        new ses.ReceiptRule(this, "ReceiptRule", {
            ruleSet: props.inboundRuleSet,
            receiptRuleName: `hsa-receipts-${stage}`,
            recipients: [`receipts@${hsaMailDomain(stage)}`],
            actions: [
                new sesActions.S3({
                    bucket: dataBucket,
                    objectKeyPrefix: "raw-emails/",
                }),
                new sesActions.Lambda({
                    function: this.handler,
                }),
            ],
        });

        this.createMailDomain(props.rootZone, stage);
    }

    /**
     * The Lambda function that turns an email body into a PDF. It reads HTML from strangers, so it gets no
     * permission on the bucket: the receipt Lambda gives it presigned URLs. It has no alarm, because the
     * receipt Lambda waits for it and reports each failure, a timeout or a crash too.
     */
    private createRenderer(stage: Stage): lambda.Function {
        const logGroup = new logs.LogGroup(this, "RendererLogGroup", {
            logGroupName: `/aws/lambda/hsa-email-renderer-${stage}`,
            retention: logs.RetentionDays.ONE_MONTH,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
        });

        return new lambda.DockerImageFunction(this, "EmailRenderer", {
            functionName: `hsa-email-renderer-${stage}`,
            code: lambda.DockerImageCode.fromImageAsset("../lambda/renderer", {
                platform: ecrAssets.Platform.LINUX_AMD64,
            }),
            architecture: lambda.Architecture.X86_64,
            memorySize: 2048,
            // The receipt Lambda waits for this function, so this must stay well below its own timeout.
            timeout: cdk.Duration.seconds(60),
            logGroup,
        });
    }

    private createLambda(
        props: HsaReceiptsStackProps,
        notificationTopic: sns.Topic,
        renderer: lambda.Function,
    ): lambda.Function {
        const { stage, dataBucket } = props;

        const logGroup = new logs.LogGroup(this, "LambdaLogGroup", {
            logGroupName: `/aws/lambda/hsa-receipt-archiver-${stage}`,
            retention: logs.RetentionDays.ONE_MONTH,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
        });

        const handler = new lambda.Function(this, "ReceiptArchiver", {
            functionName: `hsa-receipt-archiver-${stage}`,
            runtime: lambda.Runtime.PYTHON_3_13,
            handler: "corderohq.receipt_handler.process_receipt",
            code: lambda.Code.fromAsset("../lambda", {
                exclude: LAMBDA_ASSET_EXCLUDE,
                bundling: {
                    image: lambda.Runtime.PYTHON_3_13.bundlingImage,
                    user: "root",
                    command: [
                        "bash",
                        "-c",
                        [
                            "dnf install -y ghostscript",
                            "pip install -r requirements.txt -t /asset-output",
                            "cp -r src/corderohq /asset-output/",
                            "mkdir -p /asset-output/bin /asset-output/lib",
                            "cp /usr/bin/gs /asset-output/bin/gs",
                            "ldd /usr/bin/gs | awk '/=>/ {print $3}' | xargs -I{} cp {} /asset-output/lib/",
                            "cp -rL /usr/share/ghostscript /asset-output/share/",
                        ].join(" && "),
                    ],
                },
            }),
            memorySize: 1024,
            timeout: cdk.Duration.minutes(5),
            // SES starts this function asynchronously, and AWS then runs a failed email again, two times by
            // default. A second run would add the receipts of the first run to the ledger again.
            retryAttempts: 0,
            logGroup,
            // `LD_LIBRARY_PATH` and `GS_LIB` are absent on purpose. The Ghostscript libraries
            // in `/var/task/lib` include a `libcrypto.so.3` from the build image. A
            // function-level `LD_LIBRARY_PATH` makes the Python `ssl` module load that library
            // in place of the runtime library, and the import of `ssl` then fails. `pdf.py`
            // sets both variables on the Ghostscript subprocess instead.
            environment: {
                BUCKET_NAME: dataBucket.bucketName,
                SNS_TOPIC_ARN: notificationTopic.topicArn,
                SNS_ALERT_TOPIC_ARN: props.alertTopic.topicArn,
                SSM_API_KEY_PARAM: `/hsa/${stage}/anthropic-api-key`,
                SSM_ALLOWED_SENDERS_PARAM: `/hsa/${stage}/allowed-senders`,
                SSM_PATIENTS_PARAM: `/hsa/${stage}/patients`,
                RENDERER_FUNCTION_NAME: renderer.functionName,
            },
        });

        dataBucket.grantReadWrite(handler);
        renderer.grantInvoke(handler);

        handler.addToRolePolicy(
            new iam.PolicyStatement({
                actions: ["ssm:GetParameter"],
                resources: [
                    cdk.Arn.format(
                        {
                            service: "ssm",
                            resource: "parameter",
                            resourceName: `hsa/${stage}/*`,
                        },
                        this,
                    ),
                ],
            }),
        );

        notificationTopic.grantPublish(handler);
        props.alertTopic.grantPublish(handler);

        return handler;
    }

    /**
     * The SES identity and the DNS records of the mail domain of the stage. SES receives mail only
     * for a verified domain. Easy DKIM verifies it through the three CNAME records. The prod
     * identity has RETAIN, so that a stack delete does not stop the mail.
     *
     * `Identity.publicHostedZone()` would verify the zone name, corderohq.com, and not the
     * subdomain. So the identity takes the domain name, and the records are made here. The record
     * names from SES are tokens with the full name, so the L1 record set takes them as they are.
     */
    private createMailDomain(rootZone: route53.IHostedZone, stage: Stage): void {
        const mailDomain = hsaMailDomain(stage);

        const identity = new ses.EmailIdentity(this, "MailIdentity", {
            identity: ses.Identity.domain(mailDomain),
        });
        if (stage === "prod") {
            identity.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
        }

        const dkimRecords = [
            { id: "DkimRecord1", name: identity.dkimDnsTokenName1, value: identity.dkimDnsTokenValue1 },
            { id: "DkimRecord2", name: identity.dkimDnsTokenName2, value: identity.dkimDnsTokenValue2 },
            { id: "DkimRecord3", name: identity.dkimDnsTokenName3, value: identity.dkimDnsTokenValue3 },
        ];
        for (const record of dkimRecords) {
            new route53.CfnRecordSet(this, record.id, {
                hostedZoneId: rootZone.hostedZoneId,
                name: record.name,
                type: "CNAME",
                resourceRecords: [record.value],
                ttl: "1800",
            });
        }

        // The record name is explicit. Without it, the record would go to the zone apex, and SES
        // would take the mail of corderohq.com.
        new route53.MxRecord(this, "SesMxRecord", {
            zone: rootZone,
            recordName: mailDomain,
            values: [{ priority: 10, hostName: `inbound-smtp.${this.region}.amazonaws.com` }],
        });
    }
}
