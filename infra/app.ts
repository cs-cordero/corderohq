#!/usr/bin/env node
import * as cdk from "aws-cdk-lib";
import { DnsStack } from "./lib/dns-stack";
import { HsaDataStack } from "./lib/hsa-data-stack";
import { HsaReceiptsStack } from "./lib/hsa-receipts-stack";
import { HsaWebStack } from "./lib/hsa-web-stack";
import { LegacyHsaReceiptsStack } from "./lib/legacy/hsa-receipt-archiver-stack";
import { LegacyHsaWebStack } from "./lib/legacy/hsa-web-stack";
import { PersonalFinanceDynamoDbStack } from "./lib/personal-finance-dynamodb-stack";
import { PersonalFinanceWebStack } from "./lib/personal-finance-web-stack";
import { PlatformAuthStack } from "./lib/platform-auth-stack";
import { PlatformStack } from "./lib/platform-stack";
import type { Stage } from "./lib/constants";

const app = new cdk.App();

const env = {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: "us-east-1",
};

// The single corderohq.com hosted zone. Deploy this stack before all the others. The shared
// certificate cannot complete its DNS validation until this zone is authoritative in public DNS.
const dns = new DnsStack(app, "DnsStack", { env, terminationProtection: true });

const platform = new PlatformStack(app, "PlatformStack", {
    env,
    terminationProtection: true,
    rootZone: dns.rootZone,
});
platform.addStackDependency(dns);

// The legacy HSA stacks. They hold the live prod HSA system until the cutover. Do not deploy
// them: they bundle the current code, and a deploy would put the new code in the old system. They
// stay here only because they import exports from PlatformStack. If they leave the app, the next
// PlatformStack deploy tries to delete those exports, and CloudFormation refuses it.
const legacyHsaReceipts = new LegacyHsaReceiptsStack(app, "HsaReceiptArchiverStack", {
    env,
    terminationProtection: true,
    rootZone: dns.rootZone,
    alertTopic: platform.alertTopic,
});
legacyHsaReceipts.addStackDependency(platform);

const legacyHsaWeb = new LegacyHsaWebStack(app, "HsaWebStack", {
    env,
    terminationProtection: true,
    userPool: platform.userPool,
    assetsBucket: platform.assetsBucket,
    distribution: platform.distribution,
    dataBucket: legacyHsaReceipts.bucket,
    processorFunction: legacyHsaReceipts.handler,
    rootZone: dns.rootZone,
    certificate: platform.certificate,
    alertTopic: platform.alertTopic,
});
legacyHsaWeb.addStackDependency(platform);
legacyHsaWeb.addStackDependency(legacyHsaReceipts);

// The sign-in parts of one stage: the Cognito client that every site of the stage uses, and the
// Cognito groups. The prod stack has termination protection, so that a `cdk destroy` by mistake
// cannot remove the client.
function createPlatformAuthStack(stage: Stage): PlatformAuthStack {
    const auth = new PlatformAuthStack(app, `Platform-${stage}-AuthStack`, {
        env,
        stage,
        terminationProtection: stage === "prod",
        userPool: platform.userPool,
    });
    auth.addStackDependency(platform);
    return auth;
}

// The personal finance app. Make one set of stacks for each stage. The prod stacks have
// termination protection, so that a `cdk destroy` by mistake cannot remove the live data.
function createPersonalFinanceStacks(stage: Stage, auth: PlatformAuthStack): void {
    const prefix = `PersonalFinance-${stage}`;
    const terminationProtection = stage === "prod";

    const data = new PersonalFinanceDynamoDbStack(app, `${prefix}-DynamoDbStack`, {
        env,
        stage,
        terminationProtection,
    });
    data.addStackDependency(platform);

    const web = new PersonalFinanceWebStack(app, `${prefix}-WebStack`, {
        env,
        stage,
        terminationProtection,
        userPool: platform.userPool,
        userPoolClient: auth.userPoolClient,
        rootZone: dns.rootZone,
        certificate: platform.certificate,
        alertTopic: platform.alertTopic,
        categoryGroupTable: data.categoryGroupTable,
        categoryTable: data.categoryTable,
        budgetTable: data.budgetTable,
        budgetAuditLogTable: data.budgetAuditLogTable,
        transactionsTable: data.transactionsTable,
        incomeSourceTable: data.incomeSourceTable,
        plannedIncomeTable: data.plannedIncomeTable,
        profileTable: data.profileTable,
        accountTable: data.accountTable,
        netWorthSnapshotTable: data.netWorthSnapshotTable,
        noteTable: data.noteTable,
    });
    web.addStackDependency(platform);
    web.addStackDependency(auth);
    web.addStackDependency(data);
}

// The HSA app. Make one set of stacks for each stage. The prod stacks have termination protection,
// so that a `cdk destroy` by mistake cannot remove the ledger or the receipts.
//
// The prod web stack waits for the cutover. The legacy distribution holds the name
// hsa.corderohq.com until then, and CloudFront refuses a second distribution with that name.
function createHsaStacks(stage: Stage, auth: PlatformAuthStack): void {
    const prefix = `Hsa-${stage}`;
    const terminationProtection = stage === "prod";

    const data = new HsaDataStack(app, `${prefix}-DataStack`, {
        env,
        stage,
        terminationProtection,
    });

    const receipts = new HsaReceiptsStack(app, `${prefix}-ReceiptsStack`, {
        env,
        stage,
        terminationProtection,
        dataBucket: data.bucket,
        inboundRuleSet: platform.inboundRuleSet,
        rootZone: dns.rootZone,
        alertTopic: platform.alertTopic,
    });
    receipts.addStackDependency(platform);
    receipts.addStackDependency(data);

    if (stage === "prod") {
        return;
    }

    const web = new HsaWebStack(app, `${prefix}-WebStack`, {
        env,
        stage,
        terminationProtection,
        userPool: platform.userPool,
        userPoolClient: auth.userPoolClient,
        dataBucket: data.bucket,
        processorFunction: receipts.handler,
        rootZone: dns.rootZone,
        certificate: platform.certificate,
        alertTopic: platform.alertTopic,
    });
    web.addStackDependency(platform);
    web.addStackDependency(auth);
    web.addStackDependency(data);
    web.addStackDependency(receipts);
}

for (const stage of ["prod", "dev"] as const) {
    const auth = createPlatformAuthStack(stage);
    createPersonalFinanceStacks(stage, auth);
    createHsaStacks(stage, auth);
}
