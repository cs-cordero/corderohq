import json
import os
import re
import shutil
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from enum import Enum, StrEnum
from pathlib import Path
from typing import Protocol, Self, assert_never

_ROOT = Path(__file__).resolve().parents[2]
_INFRA = _ROOT / "infra"
_WEB = _ROOT / "web"
_LAMBDA_SOURCE = _ROOT / "lambda" / "src"
_CDK_OUT = _INFRA / "cdk.out"
_ASSET_PREFIX = "asset."
_ZIP_CACHE = _CDK_OUT / ".cache"
_DEFAULT_CONCURRENCY = 4
_REGION = "us-east-1"
_PROD_BRANCH = "main"
_REMOTE = "origin"
_MARKER_OUTPUT = "DeployMarker"
_BOOTSTRAP_STACK = "CDKToolkit"
_STAGE_PATTERN = re.compile(r"-(dev|prod)-")
_SHORT_HASH = 7
_USE_COLOR = sys.stdout.isatty() and "NO_COLOR" not in os.environ

_USAGE = """\
Usage: ./deploy.sh <command> [options]

Deploy corderohq to dev and prod, or show the git state that each stage runs.

Commands:
  status    Show the deployed state of each stage, and compare dev with prod.
  dev       Deploy every dev stack.
  prod      Deploy the shared stacks, then every prod stack.
  all       Deploy the shared stacks and every dev stack, then every prod stack.

A deploy does these steps:
  1. prod and all only: check for branch main, a clean tree, and main == origin/main.
  2. Run ./check.sh --no-fix. A failure stops the deploy.
  3. Remove the templates and the old builds, build the web apps, and run cdk synth.
     Lambda bundles stay cached, so Docker runs only for a changed Lambda source.
  4. Deploy each stack of the target with `cdk deploy --exclusively`, 4 at a time by default.
  5. Show the status.

Options:
  --concurrency <count>       Deploy at most this many stacks at a time. The CDK can ask you to approve a
                              security change, such as a new IAM permission, only when the count is 1.
  --force                     dev: skip step 2.
  --seriously-force-on-prod   With --force, on prod or all: skip steps 1 and 2.
  -h, --help                  Show this help.

AWS credentials come from your shell (aws login, AWS_PROFILE). The repo holds none.
"""


class Command(StrEnum):
    STATUS = "status"
    DEV = "dev"
    PROD = "prod"
    ALL = "all"


class Group(StrEnum):
    SHARED = "shared"
    PROD = "prod"
    DEV = "dev"


class _Color(Enum):
    BOLD = "1"
    DIM = "2"
    RED = "31"
    GREEN = "32"
    YELLOW = "33"
    CYAN = "36"


class DeployError(Exception):
    """An error that stops the script. main() prints the message and exits with 1."""


class UsageError(DeployError):
    """A bad command line. main() prints the message and a hint, and exits with 2."""


@dataclass(frozen=True)
class Options:
    command: Command
    force: bool
    seriously_force_on_prod: bool
    concurrency: int = _DEFAULT_CONCURRENCY

    @property
    def touches_prod(self) -> bool:
        return self.command in (Command.PROD, Command.ALL)

    @property
    def skips_guards(self) -> bool:
        """Return True when the flags override the git checks and ./check.sh for this target."""

        if self.touches_prod:
            return self.force and self.seriously_force_on_prod
        return self.force


@dataclass(frozen=True)
class Marker:
    """The git state that infra/lib/deploy-marker.ts writes into each stack at synth time."""

    commit: str
    branch: str
    dirty: bool
    diff_hash: str

    @classmethod
    def parse(cls, text: str) -> Self | None:
        """Return the marker in a stack output, or None if the text is not a valid marker."""

        try:
            data = json.loads(text)
            return cls(
                commit=str(data["commit"]),
                branch=str(data["branch"]),
                dirty=bool(data["dirty"]),
                diff_hash=str(data["diffHash"]),
            )
        except (ValueError, KeyError, TypeError):
            return None

    @property
    def short(self) -> str:
        return self.commit[:_SHORT_HASH]

    @property
    def tree(self) -> str:
        return f"+dirty {self.diff_hash[:6]}" if self.dirty else "clean"


@dataclass(frozen=True)
class DeployedStack:
    name: str
    marker: Marker | None
    updated: datetime
    status: str


@dataclass(frozen=True)
class NotDeployed:
    pass


@dataclass(frozen=True)
class Uniform:
    marker: Marker
    stacks: tuple[DeployedStack, ...]


@dataclass(frozen=True)
class Mixed:
    stacks: tuple[DeployedStack, ...]

    @property
    def has_no_markers(self) -> bool:
        return all(stack.marker is None for stack in self.stacks)


type GroupState = NotDeployed | Uniform | Mixed


@dataclass(frozen=True)
class InSync:
    pass


@dataclass(frozen=True)
class SameCommit:
    """The two groups run one commit, but with different uncommitted changes."""


@dataclass(frozen=True)
class Ahead:
    leader: Group
    leader_marker: Marker
    trailer: Group
    trailer_marker: Marker
    count: int


@dataclass(frozen=True)
class Diverged:
    left: Group
    left_marker: Marker
    left_count: int
    right: Group
    right_marker: Marker
    right_count: int
    base: str


@dataclass(frozen=True)
class MissingCommit:
    commits: tuple[str, ...]


type Relation = InSync | SameCommit | Ahead | Diverged | MissingCommit


class GitHistory(Protocol):
    def has_commit(self, commit: str) -> bool: ...

    def is_ancestor(self, ancestor: str, descendant: str) -> bool: ...

    def count_between(self, base: str, tip: str) -> int: ...

    def merge_base(self, first: str, second: str) -> str: ...


class LocalGit:
    """The GitHistory of the local repo."""

    def has_commit(self, commit: str) -> bool:
        return _succeeds(["git", "cat-file", "-e", f"{commit}^{{commit}}"])

    def is_ancestor(self, ancestor: str, descendant: str) -> bool:
        return _succeeds(["git", "merge-base", "--is-ancestor", ancestor, descendant])

    def count_between(self, base: str, tip: str) -> int:
        return int(_capture(["git", "rev-list", "--count", f"{base}..{tip}"]))

    def merge_base(self, first: str, second: str) -> str:
        return _capture(["git", "merge-base", first, second]).strip()


def parse_args(argv: Sequence[str]) -> Options | None:
    """Return the options of a command line, or None if the user asked for the help text."""

    if not argv or any(arg in ("-h", "--help") for arg in argv):
        return None
    command_text, *flags = argv
    try:
        command = Command(command_text)
    except ValueError:
        raise UsageError(f"Unknown command: {command_text}") from None

    force = False
    seriously_force_on_prod = False
    concurrency: int | None = None
    remaining = iter(flags)
    for flag in remaining:
        match flag:
            case "--concurrency":
                concurrency = _parse_concurrency(next(remaining, ""))
            case "--force":
                force = True
            case "--seriously-force-on-prod":
                seriously_force_on_prod = True
            case _:
                raise UsageError(f"Unknown option: {flag}")

    if command is Command.STATUS and (force or seriously_force_on_prod or concurrency is not None):
        raise UsageError("status takes no options.")
    if seriously_force_on_prod and command is Command.DEV:
        raise UsageError("--seriously-force-on-prod applies only to prod and all.")
    if seriously_force_on_prod and not force:
        raise UsageError("--seriously-force-on-prod also needs --force.")
    return Options(
        command=command,
        force=force,
        seriously_force_on_prod=seriously_force_on_prod,
        concurrency=_DEFAULT_CONCURRENCY if concurrency is None else concurrency,
    )


def _parse_concurrency(text: str) -> int:
    if not re.fullmatch(r"[1-9][0-9]?", text):
        raise UsageError("--concurrency needs a number from 1 to 99, such as --concurrency 1.")
    return int(text)


def group_of(stack_name: str) -> Group:
    """Return the group of a stack from its name. A name with no stage, such as PlatformStack, is shared."""

    match = _STAGE_PATTERN.search(stack_name)
    if match is None:
        return Group.SHARED
    return Group(match.group(1))


def deploy_batches(command: Command, stack_names: Sequence[str]) -> list[list[str]]:
    """Return the stack names to deploy, as an ordered list of `cdk deploy` runs."""

    groups: dict[Group, list[str]] = {group: [] for group in Group}
    for name in stack_names:
        groups[group_of(name)].append(name)

    match command:
        case Command.DEV:
            needed = [Group.DEV]
            batches = [groups[Group.DEV]]
        case Command.PROD:
            needed = [Group.SHARED, Group.PROD]
            batches = [groups[Group.SHARED] + groups[Group.PROD]]
        case Command.ALL:
            needed = [Group.SHARED, Group.DEV, Group.PROD]
            batches = [groups[Group.SHARED] + groups[Group.DEV], groups[Group.PROD]]
        case Command.STATUS:
            raise ValueError("status deploys no stacks")
        case _:
            assert_never(command)

    for group in needed:
        if not groups[group]:
            raise DeployError(f"The synthesized app has no {group} stacks.")
    return batches


def summarize(stacks: Sequence[DeployedStack]) -> GroupState:
    if not stacks:
        return NotDeployed()
    markers = {stack.marker for stack in stacks}
    if len(markers) == 1:
        marker = next(iter(markers))
        if marker is not None:
            return Uniform(marker=marker, stacks=tuple(stacks))
    return Mixed(stacks=tuple(stacks))


def compare(left: Group, left_marker: Marker, right: Group, right_marker: Marker, history: GitHistory) -> Relation:
    """Return how the commits of two groups relate in the git history."""

    missing = tuple(marker.commit for marker in (left_marker, right_marker) if not history.has_commit(marker.commit))
    if missing:
        return MissingCommit(commits=tuple(dict.fromkeys(missing)))

    if left_marker.commit == right_marker.commit:
        same_changes = left_marker.dirty == right_marker.dirty and left_marker.diff_hash == right_marker.diff_hash
        return InSync() if same_changes else SameCommit()

    if history.is_ancestor(left_marker.commit, right_marker.commit):
        count = history.count_between(left_marker.commit, right_marker.commit)
        return Ahead(leader=right, leader_marker=right_marker, trailer=left, trailer_marker=left_marker, count=count)
    if history.is_ancestor(right_marker.commit, left_marker.commit):
        count = history.count_between(right_marker.commit, left_marker.commit)
        return Ahead(leader=left, leader_marker=left_marker, trailer=right, trailer_marker=right_marker, count=count)

    base = history.merge_base(left_marker.commit, right_marker.commit)
    return Diverged(
        left=left,
        left_marker=left_marker,
        left_count=history.count_between(base, left_marker.commit),
        right=right,
        right_marker=right_marker,
        right_count=history.count_between(base, right_marker.commit),
        base=base,
    )


def render_graph(relation: Relation) -> list[str]:
    """Return the lines of a small commit graph for two groups, or no lines if the commits are not known."""

    match relation:
        case InSync() | SameCommit() | MissingCommit():
            return []
        case Ahead(leader=leader, leader_marker=leader_marker, trailer=trailer, trailer_marker=trailer_marker):
            between = relation.count - 1
            middle = f"│  {between} {_plural(between, 'commit')} between" if between > 0 else "│"
            return [
                f"  {leader_marker.short} ●  {leader}",
                f"  {' ' * _SHORT_HASH} {middle}",
                f"  {trailer_marker.short} ●  {trailer}",
            ]
        case Diverged():
            pad = " " * _SHORT_HASH
            return [
                f"  {relation.left_marker.short} ●  {relation.left} (+{relation.left_count})",
                f"  {pad} │ ● {relation.right_marker.short}  {relation.right} (+{relation.right_count})",
                f"  {pad} │/",
                f"  {relation.base[:_SHORT_HASH]} ●  merge base",
            ]
        case _:
            assert_never(relation)


def describe_relation(relation: Relation, left: Group, right: Group) -> tuple[_Color, str]:
    match relation:
        case InSync():
            return _Color.GREEN, f"✔ {left} and {right} are in sync."
        case SameCommit():
            return _Color.YELLOW, f"⚠ {left} and {right} run the same commit, but different uncommitted changes."
        case Ahead():
            noun = _plural(relation.count, "commit")
            return _Color.YELLOW, f"⚠ {relation.leader} is {relation.count} {noun} ahead of {relation.trailer}."
        case Diverged():
            return _Color.RED, (
                f"✖ {left} and {right} diverged: {left} has {relation.left_count} and {right} has "
                f"{relation.right_count} {_plural(relation.right_count, 'commit')} after "
                f"{relation.base[:_SHORT_HASH]}."
            )
        case MissingCommit():
            commits = ", ".join(commit[:_SHORT_HASH] for commit in relation.commits)
            return _Color.RED, f"✖ The local repo does not have {commits}. Run `git fetch`, then try again."
        case _:
            assert_never(relation)


def render_status(states: dict[Group, GroupState], local: str, history: GitHistory) -> list[str]:
    lines = [*_render_table(states, local), ""]

    dev, prod, shared = states[Group.DEV], states[Group.PROD], states[Group.SHARED]
    if isinstance(dev, Uniform) and isinstance(prod, Uniform):
        relation = compare(Group.PROD, prod.marker, Group.DEV, dev.marker, history)
        graph = render_graph(relation)
        if graph:
            lines += [*graph, ""]
        color, text = describe_relation(relation, Group.PROD, Group.DEV)
        lines.append(_paint(text, color))
    else:
        unknown = " and ".join(group for group in (Group.PROD, Group.DEV) if not isinstance(states[group], Uniform))
        lines.append(
            _paint(f"✖ The status cannot compare dev with prod. The state of {unknown} is not known.", _Color.RED)
        )

    if isinstance(shared, Uniform) and isinstance(prod, Uniform):
        if shared.marker == prod.marker:
            lines.append(_paint("✔ The shared stacks match prod.", _Color.GREEN))
        else:
            lines.append(_paint("⚠ The shared stacks do not match prod.", _Color.YELLOW))

    for group, state in states.items():
        lines += _describe_group(group, state)
    return lines


def show_status() -> None:
    _step("Read the deploy markers from CloudFormation")
    stacks = _read_deployed_stacks()
    states = {group: summarize([stack for stack in stacks if group_of(stack.name) is group]) for group in Group}
    print()
    print("\n".join(render_status(states, _local_state(), LocalGit())))


def deploy(options: Options) -> None:
    _step("Check the AWS session")
    if not _succeeds(["aws", "sts", "get-caller-identity", "--region", _REGION]):
        raise DeployError("The AWS session is not valid. Run `aws login`, then try again.")

    if options.touches_prod:
        if options.skips_guards:
            _warn("Skipped the git checks for prod (--force --seriously-force-on-prod).")
        else:
            _check_prod_git()
        _confirm_prod()

    if options.skips_guards:
        _warn("Skipped ./check.sh (--force).")
    else:
        _step("Run ./check.sh --no-fix")
        if not _stream([str(_ROOT / "check.sh"), "--no-fix"], _ROOT):
            raise DeployError("./check.sh failed. Nothing was deployed.")

    _clean()
    _step("Build the web apps")
    if not _stream(["npm", "run", "build"], _WEB):
        raise DeployError("The web build failed. Nothing was deployed.")
    _step("Synthesize the CDK app")
    if not _stream(["npx", "cdk", "synth", "--quiet"], _INFRA):
        raise DeployError("cdk synth failed. Nothing was deployed.")
    _prune_unused_assets()

    # The CDK deploys each stack after its dependencies, whatever the concurrency.
    concurrency = str(options.concurrency)
    for batch in deploy_batches(options.command, _synthesized_stacks()):
        _step(f"Deploy {', '.join(batch)}")
        command = ["npx", "cdk", "deploy", "--app", "cdk.out", "--exclusively", "--concurrency", concurrency, *batch]
        if not _stream(command, _INFRA):
            raise DeployError("cdk deploy failed. Run ./deploy.sh status to see what each stage runs now.")

    print()
    show_status()


def main(argv: Sequence[str]) -> int:
    try:
        options = parse_args(argv)
        if options is None:
            print(_USAGE, end="")
            return 0
        match options.command:
            case Command.STATUS:
                show_status()
            case Command.DEV | Command.PROD | Command.ALL:
                deploy(options)
            case _:
                assert_never(options.command)
    except UsageError as error:
        print(f"deploy.sh: {error}\nRun ./deploy.sh --help to see the commands.", file=sys.stderr)
        return 2
    except DeployError as error:
        print(_paint(f"deploy.sh: {error}", _Color.RED), file=sys.stderr)
        return 1
    except FileNotFoundError as error:
        print(_paint(f"deploy.sh: this tool is not installed: {error.filename}", _Color.RED), file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print(file=sys.stderr)
        return 130
    return 0


def _check_prod_git() -> None:
    _step("Check the git state for prod")
    branch = _capture(["git", "rev-parse", "--abbrev-ref", "HEAD"]).strip()
    if branch != _PROD_BRANCH:
        raise DeployError(f"A prod deploy needs the branch {_PROD_BRANCH}. The branch is {branch}.")
    changes = _capture(["git", "status", "--porcelain"]).strip()
    if changes:
        raise DeployError(f"A prod deploy needs a clean working tree. git status shows:\n{changes}")
    _capture(["git", "fetch", "--quiet", _REMOTE, _PROD_BRANCH])
    local = _capture(["git", "rev-parse", "HEAD"]).strip()
    remote = _capture(["git", "rev-parse", f"{_REMOTE}/{_PROD_BRANCH}"]).strip()
    if local != remote:
        raise DeployError(
            f"A prod deploy needs {_PROD_BRANCH} == {_REMOTE}/{_PROD_BRANCH}. "
            f"Local is {local[:_SHORT_HASH]} and remote is {remote[:_SHORT_HASH]}."
        )


def _confirm_prod() -> None:
    try:
        answer = input(_paint("Type 'prod' to deploy to prod: ", _Color.BOLD))
    except EOFError:
        answer = ""
    if answer.strip() != "prod":
        raise DeployError("Stopped. Nothing was deployed.")


def _clean() -> None:
    """Remove the synthesized templates and the old builds, but keep the assets and their zips in cdk.out.

    The CDK names each asset folder, and the zip of it in cdk.out/.cache, with a hash of its source files and its
    bundle command. A kept asset is thus safe to use again, and cdk synth runs the Docker bundle of a Lambda only
    when its source changed.
    """

    _step("Remove the synthesized templates and the old builds")
    packages = [path for path in _WEB.iterdir() if (path / "package.json").is_file() and path.name != "node_modules"]
    cdk_out = list(_CDK_OUT.iterdir()) if _CDK_OUT.is_dir() else []
    targets = [
        *(entry for entry in cdk_out if not entry.name.startswith(_ASSET_PREFIX) and entry != _ZIP_CACHE),
        _INFRA / "dist",
        *(package / "dist" for package in packages),
        *(build_info for package in packages for build_info in package.glob("*.tsbuildinfo")),
        *_LAMBDA_SOURCE.rglob("__pycache__"),
    ]
    for target in targets:
        if target.is_dir() and not target.is_symlink():
            shutil.rmtree(target)
        elif target.exists():
            target.unlink()


def _prune_unused_assets() -> None:
    """Remove each asset in cdk.out, and its zip, that no asset manifest of this synth uses.

    Without this step, the cache keeps the bundles of each old Lambda source.
    """

    used: set[str] = set()
    for manifest_path in _CDK_OUT.glob("*.assets.json"):
        manifest = json.loads(manifest_path.read_text())
        for asset in [*manifest.get("files", {}).values(), *manifest.get("dockerImages", {}).values()]:
            source = asset.get("source", {})
            used.update(str(source[key]) for key in ("path", "directory") if key in source)
    used_hashes = {name.removeprefix(_ASSET_PREFIX).removesuffix(".zip") for name in used}
    for entry in _CDK_OUT.iterdir():
        if entry.name.startswith(_ASSET_PREFIX) and entry.name not in used:
            if entry.is_dir() and not entry.is_symlink():
                shutil.rmtree(entry)
            else:
                entry.unlink()
    if _ZIP_CACHE.is_dir():
        for zip_file in _ZIP_CACHE.glob("*.zip"):
            if zip_file.stem not in used_hashes:
                zip_file.unlink()


def _synthesized_stacks() -> list[str]:
    manifest = json.loads((_CDK_OUT / "manifest.json").read_text())
    return [
        name for name, artifact in manifest["artifacts"].items() if artifact.get("type") == "aws:cloudformation:stack"
    ]


def _read_deployed_stacks() -> list[DeployedStack]:
    output = _capture(["aws", "cloudformation", "describe-stacks", "--region", _REGION, "--output", "json"])
    stacks: list[DeployedStack] = []
    for stack in json.loads(output)["Stacks"]:
        name = stack["StackName"]
        if name == _BOOTSTRAP_STACK:
            continue
        outputs = {item["OutputKey"]: item["OutputValue"] for item in stack.get("Outputs", [])}
        marker_text = outputs.get(_MARKER_OUTPUT)
        stacks.append(
            DeployedStack(
                name=name,
                marker=Marker.parse(marker_text) if marker_text is not None else None,
                updated=datetime.fromisoformat(stack.get("LastUpdatedTime") or stack["CreationTime"]),
                status=stack["StackStatus"],
            )
        )
    return sorted(stacks, key=lambda stack: stack.name)


def _local_state() -> str:
    branch = _capture(["git", "rev-parse", "--abbrev-ref", "HEAD"]).strip()
    commit = _capture(["git", "rev-parse", "--short=7", "HEAD"]).strip()
    dirty = "+dirty" if _capture(["git", "status", "--porcelain"]).strip() else ""
    return f"local: {branch} @ {commit}{dirty}"


def _render_table(states: dict[Group, GroupState], local: str) -> list[str]:
    rows: list[tuple[list[str], _Color]] = []
    for group, state in states.items():
        match state:
            case NotDeployed():
                rows.append(([str(group), "-", "not deployed", "", "", ""], _Color.DIM))
            case Uniform(marker=marker, stacks=stacks):
                icon, color = ("⚠", _Color.YELLOW) if marker.dirty else ("✔", _Color.GREEN)
                cells = [str(group), icon, marker.short, marker.branch, marker.tree, _stack_summary(stacks)]
                rows.append((cells, color))
            case Mixed(stacks=stacks):
                label = "UNKNOWN" if state.has_no_markers else "MIXED"
                rows.append(([str(group), "✖", label, "", "", _stack_summary(stacks)], _Color.RED))
            case _:
                assert_never(state)

    widths = [max(len(cells[column]) for cells, _ in rows) for column in range(len(rows[0][0]))]
    bodies = [(_join_cells(cells, widths), color) for cells, color in rows]
    title = " corderohq deploy status "
    inner = max(max(len(body) for body, _ in bodies), len(title) + len(local) + 4)
    top_fill = "─" * (inner - len(title) - len(local) - 2)
    lines = [f"┌─{title}{top_fill} {local} ─┐"]
    lines += [f"│ {_paint(body.ljust(inner), color)} │" for body, color in bodies]
    lines.append(f"└{'─' * (inner + 2)}┘")
    return lines


def _join_cells(cells: Sequence[str], widths: Sequence[int]) -> str:
    return "  ".join(cell.ljust(width) for cell, width in zip(cells, widths, strict=True))


def _stack_summary(stacks: Sequence[DeployedStack]) -> str:
    latest = max(stack.updated for stack in stacks).astimezone().strftime("%Y-%m-%d %H:%M")
    return f"{len(stacks)} {_plural(len(stacks), 'stack')}, last {latest}"


def _describe_group(group: Group, state: GroupState) -> list[str]:
    lines: list[str] = []
    match state:
        case NotDeployed():
            lines.append(_paint(f"- {group}: no stacks are deployed.", _Color.DIM))
        case Uniform(marker=marker):
            if marker.dirty:
                lines.append(_paint(f"⚠ {group} runs uncommitted changes ({marker.tree}).", _Color.YELLOW))
        case Mixed():
            fix = "./deploy.sh dev" if group is Group.DEV else "./deploy.sh prod"
            problem = "no stack has a deploy marker" if state.has_no_markers else "the stacks do not all run one state"
            lines.append(_paint(f"✖ {group}: {problem}. Run {fix} to fix it.", _Color.RED))
            name_width = max(len(stack.name) for stack in state.stacks)
            for stack in state.stacks:
                marker = stack.marker
                detail = f"{marker.short}  {marker.branch}  {marker.tree}" if marker else "no marker"
                lines.append(f"    {stack.name:<{name_width}}  {detail}")
        case _:
            assert_never(state)

    if isinstance(state, Uniform | Mixed):
        for stack in state.stacks:
            if not stack.status.endswith("_COMPLETE") or "ROLLBACK" in stack.status:
                lines.append(_paint(f"⚠ {stack.name} has the status {stack.status}.", _Color.YELLOW))
    return lines


def _plural(count: int, noun: str) -> str:
    return noun if count == 1 else f"{noun}s"


def _paint(text: str, color: _Color) -> str:
    return f"\033[{color.value}m{text}\033[0m" if _USE_COLOR else text


def _step(text: str) -> None:
    print(_paint(f"==> {text}", _Color.CYAN), flush=True)


def _warn(text: str) -> None:
    print(_paint(f"⚠ {text}", _Color.YELLOW), flush=True)


def _stream(args: list[str], cwd: Path) -> bool:
    """Run a command with the terminal as its input and output. Return True if it succeeds."""

    return subprocess.run(args, cwd=cwd, check=False).returncode == 0


def _succeeds(args: list[str]) -> bool:
    return subprocess.run(args, cwd=_ROOT, capture_output=True, check=False).returncode == 0


def _capture(args: list[str]) -> str:
    """Run a command and return its output. Raise a DeployError if the command fails."""

    try:
        result = subprocess.run(args, cwd=_ROOT, capture_output=True, text=True, check=False)
    except FileNotFoundError:
        raise DeployError(f"{args[0]} is not installed.") from None
    if result.returncode != 0:
        raise DeployError(f"`{' '.join(args)}` failed:\n{result.stderr.strip()}")
    return result.stdout


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
