import * as cdk from "aws-cdk-lib";
import type * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as apigatewayv2 from "aws-cdk-lib/aws-apigatewayv2";
import * as apigatewayv2Authorizers from "aws-cdk-lib/aws-apigatewayv2-authorizers";
import * as apigatewayv2Integrations from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import type * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as route53Targets from "aws-cdk-lib/aws-route53-targets";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3deploy from "aws-cdk-lib/aws-s3-deployment";
import type * as sns from "aws-cdk-lib/aws-sns";
import type { Construct } from "constructs";
import { addLambdaErrorAlarm } from "./alarms";
import type { Stage } from "./constants";
import { createSpaRewriteFunction } from "./spa-rewrite";
import { AUTH_DOMAIN, AUTH_ROUTE_PATHS, LAMBDA_ASSET_EXCLUDE, appUrls, hsaDomain } from "./constants";

// The build of the React app. Run `npm run build` in web/ before a deploy.
const _FRONTEND_DIR = "../web/hsa/dist";

interface HsaWebStackProps extends cdk.StackProps {
    readonly stage: Stage;
    readonly userPool: cognito.IUserPool;
    readonly userPoolClient: cognito.IUserPoolClient;
    readonly dataBucket: s3.IBucket;
    readonly processorFunction: lambda.IFunction;
    readonly rootZone: route53.IHostedZone;
    readonly certificate: acm.ICertificate;
    readonly alertTopic: sns.ITopic;
}

/**
 * The HSA site of one stage: the React frontend through CloudFront, and the API through API
 * Gateway. The page and the API have the same origin, so the API needs no CORS.
 *
 * AWS resources:
 * - CloudWatch log group: /aws/lambda/hsa-api-handler-{stage}
 * - Lambda function: hsa-api-handler-{stage} (Python 3.13, boto3 only)
 * - IAM policy: S3 read/write/delete on the data bucket, SSM GetParameter on /hsa/{stage}/patients,
 *   Lambda invoke on the receipt Lambda
 * - CloudWatch alarm (prod stage only): hsa-api-handler-prod-errors → shared alert topic
 * - API Gateway HTTP API: hsa-api-{stage} (Cognito JWT authorizer with the stage client)
 * - Lambda permission: one for the whole HTTP API to invoke hsa-api-handler-{stage}
 * - API Gateway routes: /api/ledger (GET / PUT), /api/receipt (GET / DELETE), /api/uploads (POST),
 *   /api/receipts/analyze (POST), /api/receipts/commit (POST), /api/drift (GET), /api/auth/* (POST, no
 *   authorizer: sign-in, code, passkey/start, passkey/finish, callback, refresh, sign-out)
 * - S3 bucket: corderohq-hsa-assets-{stage}-{account}-{region} (frontend assets)
 * - CloudFront distribution: S3 origin (frontend) + API Gateway origin (/api/*)
 * - CloudFront Function: hsa-spa-rewrite-{stage} (sends each app route of the default behavior to /index.html)
 * - Route 53 A record: {stage domain} → CloudFront
 * - S3 BucketDeployment: web/hsa/dist → assets bucket (CloudFront invalidation in prod, config.json
 *   injection)
 * - SSM parameter: /corderohq/deploy-marker/{stack name} (the git state of the last deploy; see
 *   deploy-marker.ts)
 */
export class HsaWebStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props: HsaWebStackProps) {
        super(scope, id, props);

        const { stage } = props;

        cdk.Tags.of(this).add("project", "hsa");
        cdk.Tags.of(this).add("stage", stage);

        const apiHandler = this.createLambda(props);

        // Alarms for the prod stage only. The dev Lambda fails often during development, and an
        // alarm on dev would make noise and hide a real one.
        if (stage === "prod") {
            addLambdaErrorAlarm(this, "ApiHandlerErrorAlarm", apiHandler, props.alertTopic);
        }

        const httpApi = this.createApiGateway(props, apiHandler);
        const { distribution, assetsBucket } = this.createCloudFront(httpApi, stage, props.certificate);
        this.createDnsRecords(props.rootZone, distribution, stage);
        this.deployFrontend(assetsBucket, distribution, props.userPoolClient, stage);

        new cdk.CfnOutput(this, "HttpApiUrl", {
            value: httpApi.apiEndpoint,
            description: `HSA HTTP API base URL (${stage}) — used as Vite /api proxy target in dev`,
        });
    }

    private createLambda(props: HsaWebStackProps): lambda.Function {
        const { stage, dataBucket, processorFunction } = props;
        const patientsParam = `/hsa/${stage}/patients`;

        const logGroup = new logs.LogGroup(this, "ApiHandlerLogGroup", {
            logGroupName: `/aws/lambda/hsa-api-handler-${stage}`,
            retention: logs.RetentionDays.ONE_MONTH,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
        });

        const apiHandler = new lambda.Function(this, "ApiHandler", {
            functionName: `hsa-api-handler-${stage}`,
            runtime: lambda.Runtime.PYTHON_3_13,
            handler: "corderohq.hsa_api_handler.handle",
            code: lambda.Code.fromAsset("../lambda", {
                exclude: LAMBDA_ASSET_EXCLUDE,
                bundling: {
                    image: lambda.Runtime.PYTHON_3_13.bundlingImage,
                    user: "root",
                    command: [
                        "bash",
                        "-c",
                        [
                            "pip install -r requirements-web.txt -t /asset-output",
                            "cp -r src/corderohq /asset-output/",
                        ].join(" && "),
                    ],
                },
            }),
            memorySize: 512,
            // API Gateway and CloudFront stop a request after 30 seconds, so a longer timeout
            // gives nothing.
            timeout: cdk.Duration.seconds(30),
            logGroup,
            environment: {
                BUCKET_NAME: dataBucket.bucketName,
                PROCESSOR_FUNCTION_NAME: processorFunction.functionName,
                SSM_PATIENTS_PARAM: patientsParam,
                APP_NAME: "hsa",
                STAGE: stage,
                COGNITO_CLIENT_ID: props.userPoolClient.userPoolClientId,
                COGNITO_HOSTED_ORIGIN: `https://${AUTH_DOMAIN}`,
            },
        });

        // The presigned POST and the presigned GET use the role of this Lambda, so the role needs
        // the S3 rights that the browser uses. The write grant includes s3:DeleteObject*.
        dataBucket.grantReadWrite(apiHandler);
        processorFunction.grantInvoke(apiHandler);

        apiHandler.addToRolePolicy(
            new iam.PolicyStatement({
                actions: ["ssm:GetParameter"],
                resources: [
                    cdk.Arn.format(
                        {
                            service: "ssm",
                            resource: "parameter",
                            resourceName: patientsParam.slice(1),
                        },
                        this,
                    ),
                ],
            }),
        );

        return apiHandler;
    }

    private createApiGateway(props: HsaWebStackProps, apiHandler: lambda.Function): apigatewayv2.HttpApi {
        const { stage } = props;

        const authorizer = new apigatewayv2Authorizers.HttpUserPoolAuthorizer("CognitoAuthorizer", props.userPool, {
            userPoolClients: [props.userPoolClient],
        });

        // One Lambda permission for the whole API, not one for each route. The Lambda resource
        // policy has a size limit.
        const integration = new apigatewayv2Integrations.HttpLambdaIntegration("ApiHandlerIntegration", apiHandler, {
            scopePermissionToRoute: false,
        });

        const httpApi = new apigatewayv2.HttpApi(this, "HttpApi", {
            apiName: `hsa-api-${stage}`,
            description: `HSA API (${stage})`,
            defaultAuthorizer: authorizer,
        });

        // Each path is listed in full. If a path is absent here, API Gateway returns 404, and the
        // Lambda never sees the request. Keep this list the same as the routes in
        // hsa_api_handler.handle.
        const routes: { path: string; methods: apigatewayv2.HttpMethod[] }[] = [
            { path: "/api/ledger", methods: [apigatewayv2.HttpMethod.GET, apigatewayv2.HttpMethod.PUT] },
            { path: "/api/receipt", methods: [apigatewayv2.HttpMethod.GET, apigatewayv2.HttpMethod.DELETE] },
            { path: "/api/uploads", methods: [apigatewayv2.HttpMethod.POST] },
            { path: "/api/receipts/analyze", methods: [apigatewayv2.HttpMethod.POST] },
            { path: "/api/receipts/commit", methods: [apigatewayv2.HttpMethod.POST] },
            { path: "/api/drift", methods: [apigatewayv2.HttpMethod.GET] },
        ];

        for (const route of routes) {
            httpApi.addRoutes({
                path: route.path,
                methods: route.methods,
                integration,
            });
        }

        // The sign-in routes have no JWT authorizer, because the user has no token yet. The handler sends
        // them to auth_routes.py, which accepts only POST with a JSON body.
        for (const path of AUTH_ROUTE_PATHS) {
            httpApi.addRoutes({
                path,
                methods: [apigatewayv2.HttpMethod.POST],
                integration,
                authorizer: new apigatewayv2.HttpNoneAuthorizer(),
            });
        }

        return httpApi;
    }

    private createCloudFront(
        httpApi: apigatewayv2.HttpApi,
        stage: Stage,
        certificate: acm.ICertificate,
    ): { distribution: cloudfront.Distribution; assetsBucket: s3.Bucket } {
        // This bucket holds the frontend build and config.json, and nothing else. A build and a
        // deploy make all of it again, so DESTROY is correct in both stages.
        const assetsBucket = new s3.Bucket(this, "AssetsBucket", {
            bucketName: `corderohq-hsa-assets-${stage}-${this.account}-${this.region}`,
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            encryption: s3.BucketEncryption.S3_MANAGED,
            enforceSSL: true,
            removalPolicy: cdk.RemovalPolicy.DESTROY,
            autoDeleteObjects: true,
        });

        const apiOriginDomain = `${httpApi.httpApiId}.execute-api.${this.region}.amazonaws.com`;

        const distribution = new cloudfront.Distribution(this, "Distribution", {
            comment: `HSA app (${stage})`,
            defaultBehavior: {
                origin: origins.S3BucketOrigin.withOriginAccessControl(assetsBucket),
                viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                cachePolicy: stage === "dev" ? cloudfront.CachePolicy.CACHING_DISABLED : undefined,
                // The React router owns every app route. See spa-rewrite.ts for the reason that
                // this is a function and not an error response.
                functionAssociations: [
                    {
                        function: createSpaRewriteFunction(this, "SpaRewriteFunction", `hsa-spa-rewrite-${stage}`),
                        eventType: cloudfront.FunctionEventType.VIEWER_REQUEST,
                    },
                ],
            },
            additionalBehaviors: {
                // This policy forwards every viewer header, and that includes Authorization.
                "/api/*": {
                    origin: new origins.HttpOrigin(apiOriginDomain),
                    viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                    cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
                    originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
                    allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
                },
            },
            defaultRootObject: "index.html",
            priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
            domainNames: [hsaDomain(stage)],
            certificate,
        });

        return { distribution, assetsBucket };
    }

    private deployFrontend(
        assetsBucket: s3.Bucket,
        distribution: cloudfront.Distribution,
        userPoolClient: cognito.IUserPoolClient,
        stage: Stage,
    ): void {
        new s3deploy.BucketDeployment(this, "FrontendDeployment", {
            sources: [
                s3deploy.Source.asset(_FRONTEND_DIR),
                s3deploy.Source.jsonData("config.json", {
                    cognitoDomain: `https://${AUTH_DOMAIN}`,
                    cognitoRegion: this.region,
                    clientId: userPoolClient.userPoolClientId,
                    stage,
                    appUrls: appUrls(stage),
                }),
            ],
            destinationBucket: assetsBucket,
            ...(stage === "prod" ? { distribution, distributionPaths: ["/*"] } : {}),
        });
    }

    private createDnsRecords(rootZone: route53.IHostedZone, distribution: cloudfront.Distribution, stage: Stage): void {
        new route53.ARecord(this, "CloudFrontAlias", {
            zone: rootZone,
            recordName: hsaDomain(stage),
            target: route53.RecordTarget.fromAlias(new route53Targets.CloudFrontTarget(distribution)),
        });
    }
}
