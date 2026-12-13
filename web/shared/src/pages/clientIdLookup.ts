/** The command that prints the Cognito app client id of the dev stack. The sign-in error screens show it. */
export const CLIENT_ID_LOOKUP = `aws cloudformation describe-stacks \\
  --stack-name PersonalFinance-dev-WebStack \\
  --query "Stacks[0].Outputs[?OutputKey=='UserPoolClientId'].OutputValue" \\
  --output text`;
