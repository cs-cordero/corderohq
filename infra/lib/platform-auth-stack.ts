import * as cdk from "aws-cdk-lib";
import * as cognito from "aws-cdk-lib/aws-cognito";
import type { Construct } from "constructs";
import type { Stage } from "./constants";
import { HSA_LOCAL_ORIGIN, PERSONAL_FINANCE_LOCAL_ORIGIN, hsaOrigin, personalFinanceOrigin } from "./constants";

interface PlatformAuthStackProps extends cdk.StackProps {
    readonly stage: Stage;
    readonly userPool: cognito.IUserPool;
}

/**
 * The sign-in parts of one stage: the Cognito client that every site of the stage uses, and the
 * Cognito groups of the stage. The user pool stays in PlatformStack, because one pool holds the
 * users of every stage.
 *
 * The groups give access. `all-access-{stage}` opens every app of the stage. Add a group
 * `{app}-{stage}` here only when a person other than the owners needs one app. The members are not
 * in the CDK, because the repo is public. Add them by hand with `admin-add-user-to-group`.
 *
 * AWS resources:
 * - Cognito User Pool Client: corderohq-web-{stage} (USER_PASSWORD_AUTH and USER_AUTH for the app
 *   sign-in page; authorization code grant, PKCE for the hosted page; the callback URLs of every
 *   site of the stage, and on dev the localhost ports)
 * - Cognito User Pool Group: all-access-{stage} (every app of the stage; RETAIN)
 * - Cognito User Pool Group: personal-finance-admin-{stage} (edits in a locked month, and the hard
 *   delete of a category; RETAIN)
 * - SSM parameter: /corderohq/deploy-marker/{stack name} (the git state of the last deploy; see
 *   deploy-marker.ts)
 */
export class PlatformAuthStack extends cdk.Stack {
    readonly userPoolClient: cognito.UserPoolClient;

    constructor(scope: Construct, id: string, props: PlatformAuthStackProps) {
        super(scope, id, props);

        const { stage, userPool } = props;

        cdk.Tags.of(this).add("project", "corderohq-platform");
        cdk.Tags.of(this).add("stage", stage);

        this.userPoolClient = this.createUserPoolClient(userPool, stage);

        this.createGroup(userPool, "AllAccessGroup", `all-access-${stage}`, `Every app of the ${stage} stage.`);
        this.createGroup(
            userPool,
            "PersonalFinanceAdminGroup",
            `personal-finance-admin-${stage}`,
            `Personal finance admins (${stage}). Members can edit a locked month and hard delete a category.`,
        );
    }

    private createUserPoolClient(userPool: cognito.IUserPool, stage: Stage): cognito.UserPoolClient {
        const siteOrigins = [personalFinanceOrigin(stage), hsaOrigin(stage)];
        if (stage === "dev") {
            siteOrigins.push(PERSONAL_FINANCE_LOCAL_ORIGIN, HSA_LOCAL_ORIGIN);
        }

        return new cognito.UserPoolClient(this, "WebAppClient", {
            userPool,
            userPoolClientName: `corderohq-web-${stage}`,
            generateSecret: false,
            preventUserExistenceErrors: true,
            enableTokenRevocation: true,
            authSessionValidity: cdk.Duration.minutes(3),
            idTokenValidity: cdk.Duration.minutes(15),
            accessTokenValidity: cdk.Duration.minutes(15),
            refreshTokenValidity: cdk.Duration.days(1),
            // The password link of the sign-in page uses USER_PASSWORD_AUTH. The passkey sign-in uses USER_AUTH.
            // SRP stays on for the Cognito hosted page.
            authFlows: { userPassword: true, userSrp: true, user: true },
            oAuth: {
                flows: { authorizationCodeGrant: true },
                callbackUrls: siteOrigins.map((origin) => `${origin}/callback`),
                logoutUrls: siteOrigins.map((origin) => `${origin}/`),
                // PROFILE puts `given_name` into the ID token. The sidebar shows it as the name of the user.
                // COGNITO_ADMIN lets a token from the hosted page register a passkey.
                scopes: [
                    cognito.OAuthScope.OPENID,
                    cognito.OAuthScope.EMAIL,
                    cognito.OAuthScope.PROFILE,
                    cognito.OAuthScope.COGNITO_ADMIN,
                ],
            },
        });
    }

    /**
     * Make one group with RETAIN. Cognito deletes the memberships with the group, and the members
     * are not in the CDK. So a group stays in Cognito when it leaves this stack, and a person
     * deletes it by hand.
     */
    private createGroup(userPool: cognito.IUserPool, id: string, groupName: string, description: string): void {
        const group = new cognito.CfnUserPoolGroup(this, id, {
            userPoolId: userPool.userPoolId,
            groupName,
            description,
        });
        group.applyRemovalPolicy(cdk.RemovalPolicy.RETAIN);
    }
}
