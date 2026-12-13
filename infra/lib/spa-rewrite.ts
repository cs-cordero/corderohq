import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import type { Construct } from "constructs";

/**
 * Make a CloudFront function that sends each app route of a single-page app to `/index.html`.
 *
 * A path with no file extension in its last segment, such as `/callback` or `/ledger`, is an app
 * route, so it gets `/index.html`. A path with an extension, such as `/assets/index.js` or
 * `/config.json`, goes to S3 unchanged.
 *
 * Attach it to the default behavior only. Do not use the `errorResponses` of the distribution for
 * this: they apply to every behavior, so a 403 or a 404 from `/api/*` would become `index.html`
 * with status 200, and the page would get HTML where it expects JSON.
 */
export function createSpaRewriteFunction(scope: Construct, id: string, functionName: string): cloudfront.Function {
    const code = [
        "function handler(event) {",
        "    var request = event.request;",
        "    var uri = request.uri;",
        '    var lastSegment = uri.substring(uri.lastIndexOf("/") + 1);',
        '    if (lastSegment.indexOf(".") === -1) {',
        '        request.uri = "/index.html";',
        "    }",
        "    return request;",
        "}",
    ].join("\n");

    return new cloudfront.Function(scope, id, {
        functionName,
        code: cloudfront.FunctionCode.fromInline(code),
        runtime: cloudfront.FunctionRuntime.JS_2_0,
    });
}
