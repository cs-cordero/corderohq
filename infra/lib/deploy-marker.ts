import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as cdk from "aws-cdk-lib";
import * as ssm from "aws-cdk-lib/aws-ssm";

// The key of the stack output that holds the marker. deploy.sh reads this output in its status command.
export const DEPLOY_MARKER_OUTPUT = "DeployMarker";

// The git state of the working tree at synth time. `diffHash` identifies the uncommitted changes, so that two
// different dirty deploys of one commit get two different markers. It is blank for a clean tree.
interface DeployMarker {
    readonly commit: string;
    readonly branch: string;
    readonly dirty: boolean;
    readonly diffHash: string;
}

const UNKNOWN_MARKER: DeployMarker = { commit: "unknown", branch: "unknown", dirty: true, diffHash: "" };

/**
 * Read the git state of the repo that holds this file. Return a marker with the commit "unknown" if git fails, so
 * that the status command treats the stacks as different from every other state.
 */
export function readDeployMarker(): DeployMarker {
    try {
        const root = git(__dirname, ["rev-parse", "--show-toplevel"]).toString().trim();
        const commit = git(root, ["rev-parse", "HEAD"]).toString().trim();
        const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]).toString().trim();
        const dirty = git(root, ["status", "--porcelain"]).toString().trim() !== "";
        return { commit, branch, dirty, diffHash: dirty ? hashUncommittedChanges(root) : "" };
    } catch {
        return UNKNOWN_MARKER;
    }
}

/**
 * Put the marker into a stack as an SSM parameter and as a stack output. The parameter is necessary because
 * CloudFormation refuses an update that changes only the outputs. With the parameter, each new marker is a real
 * resource change, and the output then changes with it.
 */
export function addDeployMarker(stack: cdk.Stack, marker: DeployMarker): void {
    const value = JSON.stringify(marker);
    new ssm.StringParameter(stack, "DeployMarkerParameter", {
        parameterName: `/corderohq/deploy-marker/${stack.stackName}`,
        description: "The git state of the last deploy of this stack. Written by infra/lib/deploy-marker.ts.",
        stringValue: value,
    });
    new cdk.CfnOutput(stack, DEPLOY_MARKER_OUTPUT, { value });
}

function git(cwd: string, args: string[]): Buffer {
    return execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
}

// Hash the diff of the tracked files against HEAD, and the name and content of each untracked file.
function hashUncommittedChanges(root: string): string {
    const hash = createHash("sha256");
    hash.update(git(root, ["diff", "HEAD", "--binary"]));
    const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]).toString().split("\0");
    for (const file of untracked.filter((name) => name !== "").sort()) {
        hash.update(file);
        hash.update("\0");
        try {
            hash.update(readFileSync(path.join(root, file)));
        } catch {
            hash.update("<unreadable>");
        }
    }
    return hash.digest("hex").slice(0, 12);
}
