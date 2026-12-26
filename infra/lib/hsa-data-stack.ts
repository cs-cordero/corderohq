import * as cdk from "aws-cdk-lib";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";
import type { Stage } from "./constants";
import { HSA_LOCAL_ORIGIN, hsaOrigin } from "./constants";

interface HsaDataStackProps extends cdk.StackProps {
    readonly stage: Stage;
}

/**
 * The HSA data of one stage: the ledger and the stored receipts.
 *
 * The prod bucket holds the family ledger and every receipt. It has RETAIN, and the prod stack has
 * termination protection. The dev bucket holds false data only, so a stack delete empties it.
 *
 * The prefixes in the bucket:
 * - `ledger/hsa-receipts.csv`: the ledger
 * - `receipts/`: the stored PDF/A receipts
 * - `raw-emails/`: the emails from SES
 * - `raw-uploads/`: the files from the presigned POST of the web upload
 * - `pending/`: the analyzed receipts that wait for the review step
 * - `render/`: the HTML and the PDF of an email body, between the receipt Lambda and the render Lambda
 * - `email-sources/`: the raw email of each receipt that the app made from an email body
 *
 * AWS resources:
 * - S3 bucket: corderohq-hsa-receipts-{stage}-{account}-{region} (versioned; lifecycle rules for
 *   raw-emails/, raw-uploads/, pending/, and render/; CORS for the presigned upload from the site; RETAIN in
 *   prod, DESTROY with auto-delete in dev)
 * - Custom resource and Lambda function (dev stage only): the auto-delete of the objects
 * - SSM parameter: /corderohq/deploy-marker/{stack name} (the git state of the last deploy; see
 *   deploy-marker.ts)
 */
export class HsaDataStack extends cdk.Stack {
    readonly bucket: s3.Bucket;

    constructor(scope: Construct, id: string, props: HsaDataStackProps) {
        super(scope, id, props);

        const { stage } = props;
        const isProd = stage === "prod";

        cdk.Tags.of(this).add("project", "hsa");
        cdk.Tags.of(this).add("stage", stage);

        const corsOrigins = [hsaOrigin(stage)];
        if (!isProd) {
            corsOrigins.push(HSA_LOCAL_ORIGIN);
        }

        this.bucket = new s3.Bucket(this, "ReceiptsBucket", {
            bucketName: `corderohq-hsa-receipts-${stage}-${this.account}-${this.region}`,
            blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
            encryption: s3.BucketEncryption.S3_MANAGED,
            enforceSSL: true,
            versioned: true,
            removalPolicy: isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY,
            autoDeleteObjects: !isProd,
            // The page sends each file straight to S3 with a presigned POST, and it can open a
            // receipt with a presigned GET.
            cors: [
                {
                    allowedOrigins: corsOrigins,
                    allowedMethods: [s3.HttpMethods.POST, s3.HttpMethods.GET],
                    allowedHeaders: ["*"],
                    maxAge: 3600,
                },
            ],
            // Only the temporary prefixes expire. The ledger, receipts/, and email-sources/ never expire,
            // and their old versions stay.
            lifecycleRules: [
                {
                    prefix: "raw-emails/",
                    tagFilters: { status: "processed" },
                    expiration: cdk.Duration.days(7),
                },
                {
                    prefix: "raw-emails/",
                    expiration: cdk.Duration.days(30),
                    noncurrentVersionExpiration: cdk.Duration.days(1),
                },
                {
                    prefix: "raw-uploads/",
                    expiration: cdk.Duration.days(1),
                    noncurrentVersionExpiration: cdk.Duration.days(1),
                },
                {
                    prefix: "pending/",
                    expiration: cdk.Duration.days(1),
                    noncurrentVersionExpiration: cdk.Duration.days(1),
                },
                {
                    prefix: "render/",
                    expiration: cdk.Duration.days(1),
                    noncurrentVersionExpiration: cdk.Duration.days(1),
                },
            ],
        });
    }
}
