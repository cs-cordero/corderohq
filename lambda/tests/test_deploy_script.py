import importlib.util
import sys
from datetime import UTC, datetime
from pathlib import Path
from types import ModuleType
from typing import Any, ClassVar

import pytest


def _load_script() -> ModuleType:
    path = Path(__file__).parent.parent / "scripts" / "deploy.py"
    spec = importlib.util.spec_from_file_location("deploy_script", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules["deploy_script"] = module
    spec.loader.exec_module(module)
    return module


deploy = _load_script()

_A = "a" * 40
_B = "b" * 40
_C = "c" * 40
_BASE = "0" * 40


class _FakeHistory:
    """A linear history _BASE → _A → _B, and a side branch _BASE → _C."""

    _PARENTS: ClassVar[dict[str, str | None]] = {_BASE: None, _A: _BASE, _B: _A, _C: _BASE}

    def has_commit(self, commit: str) -> bool:
        return commit in self._PARENTS

    def is_ancestor(self, ancestor: str, descendant: str) -> bool:
        return ancestor in self._chain(descendant)

    def count_between(self, base: str, tip: str) -> int:
        return self._chain(tip).index(base)

    def merge_base(self, first: str, second: str) -> str:
        second_chain = self._chain(second)
        return next(commit for commit in self._chain(first) if commit in second_chain)

    def _chain(self, commit: str) -> list[str]:
        chain: list[str] = []
        current: str | None = commit
        while current is not None:
            chain.append(current)
            current = self._PARENTS[current]
        return chain


def _marker(commit: str, dirty: bool = False, diff_hash: str = "") -> Any:
    return deploy.Marker(commit=commit, branch="main", dirty=dirty, diff_hash=diff_hash)


def _stack(name: str, marker: Any | None) -> Any:
    return deploy.DeployedStack(name=name, marker=marker, updated=datetime(2026, 12, 18, tzinfo=UTC), status="X")


def _compare(prod: Any, dev: Any) -> Any:
    return deploy.compare(deploy.Group.PROD, prod, deploy.Group.DEV, dev, _FakeHistory())


@pytest.mark.parametrize("argv", [[], ["--help"], ["dev", "-h"]])
def test_parse_args_returns_none_for_help(argv: list[str]) -> None:
    assert deploy.parse_args(argv) is None


def test_parse_args_reads_the_command_and_flags() -> None:
    options = deploy.parse_args(["prod", "--force", "--seriously-force-on-prod"])

    assert options == deploy.Options(command=deploy.Command.PROD, force=True, seriously_force_on_prod=True)


def test_parse_args_reads_the_concurrency() -> None:
    assert deploy.parse_args(["dev"]).concurrency == 4

    options = deploy.parse_args(["dev", "--concurrency", "1", "--force"])
    assert (options.concurrency, options.force) == (1, True)


@pytest.mark.parametrize(
    "argv",
    [
        ["deploy", "dev"],
        ["dev", "--yes"],
        ["status", "--force"],
        ["dev", "--force", "--seriously-force-on-prod"],
        ["prod", "--seriously-force-on-prod"],
        ["status", "--concurrency", "4"],
        ["dev", "--concurrency"],
        ["dev", "--concurrency", "0"],
        ["dev", "--concurrency", "two"],
        ["dev", "--concurrency", "--force"],
    ],
)
def test_parse_args_refuses_bad_command_lines(argv: list[str]) -> None:
    with pytest.raises(deploy.UsageError):
        deploy.parse_args(argv)


@pytest.mark.parametrize(
    ("argv", "skips_guards"),
    [
        (["dev"], False),
        (["dev", "--force"], True),
        (["prod", "--force"], False),
        (["all", "--force"], False),
        (["prod", "--force", "--seriously-force-on-prod"], True),
        (["all", "--force", "--seriously-force-on-prod"], True),
    ],
)
def test_prod_guards_need_both_flags(argv: list[str], skips_guards: bool) -> None:
    options = deploy.parse_args(argv)

    assert options is not None
    assert options.skips_guards is skips_guards


@pytest.mark.parametrize(
    ("name", "group"),
    [
        ("DnsStack", "shared"),
        ("PlatformStack", "shared"),
        ("Platform-dev-AuthStack", "dev"),
        ("Hsa-prod-WebStack", "prod"),
        ("NewApp-dev-Stack", "dev"),
    ],
)
def test_group_of_reads_the_stage_from_the_name(name: str, group: str) -> None:
    assert deploy.group_of(name) == group


_STACKS = ["DnsStack", "PlatformStack", "Hsa-prod-WebStack", "Hsa-dev-WebStack", "Platform-dev-AuthStack"]


def test_deploy_batches_for_each_command() -> None:
    assert deploy.deploy_batches(deploy.Command.DEV, _STACKS) == [["Hsa-dev-WebStack", "Platform-dev-AuthStack"]]
    assert deploy.deploy_batches(deploy.Command.PROD, _STACKS) == [["DnsStack", "PlatformStack", "Hsa-prod-WebStack"]]
    assert deploy.deploy_batches(deploy.Command.ALL, _STACKS) == [
        ["DnsStack", "PlatformStack", "Hsa-dev-WebStack", "Platform-dev-AuthStack"],
        ["Hsa-prod-WebStack"],
    ]


def test_deploy_batches_refuses_a_target_with_no_stacks() -> None:
    with pytest.raises(deploy.DeployError):
        deploy.deploy_batches(deploy.Command.PROD, ["Hsa-dev-WebStack", "DnsStack"])


def test_marker_parse_reads_the_stack_output() -> None:
    text = '{"commit":"abc","branch":"main","dirty":true,"diffHash":"f3a1"}'

    assert deploy.Marker.parse(text) == deploy.Marker(commit="abc", branch="main", dirty=True, diff_hash="f3a1")
    assert deploy.Marker.parse("not json") is None
    assert deploy.Marker.parse('{"commit":"abc"}') is None


def test_summarize_states() -> None:
    marker = _marker(_A)

    assert isinstance(deploy.summarize([]), deploy.NotDeployed)
    assert deploy.summarize([_stack("x", marker), _stack("y", marker)]).marker == marker
    assert isinstance(deploy.summarize([_stack("x", marker), _stack("y", _marker(_B))]), deploy.Mixed)

    missing = deploy.summarize([_stack("x", marker), _stack("y", None)])
    assert isinstance(missing, deploy.Mixed)
    assert not missing.has_no_markers
    assert deploy.summarize([_stack("x", None)]).has_no_markers


def test_compare_in_sync_needs_the_same_uncommitted_changes() -> None:
    assert isinstance(_compare(_marker(_A), _marker(_A)), deploy.InSync)
    assert isinstance(_compare(_marker(_A, True, "x"), _marker(_A, True, "x")), deploy.InSync)
    assert isinstance(_compare(_marker(_A), _marker(_A, True, "x")), deploy.SameCommit)
    assert isinstance(_compare(_marker(_A, True, "x"), _marker(_A, True, "y")), deploy.SameCommit)


def test_compare_ahead_in_both_directions() -> None:
    dev_ahead = _compare(_marker(_BASE), _marker(_B))
    assert (dev_ahead.leader, dev_ahead.trailer, dev_ahead.count) == ("dev", "prod", 2)

    prod_ahead = _compare(_marker(_B), _marker(_A))
    assert (prod_ahead.leader, prod_ahead.trailer, prod_ahead.count) == ("prod", "dev", 1)


def test_compare_diverged() -> None:
    relation = _compare(_marker(_B), _marker(_C))

    assert isinstance(relation, deploy.Diverged)
    assert (relation.base, relation.left_count, relation.right_count) == (_BASE, 2, 1)


def test_compare_unknown_commit() -> None:
    relation = _compare(_marker("unknown"), _marker(_A))

    assert relation == deploy.MissingCommit(commits=("unknown",))


def test_render_status_shows_every_group_and_the_verdict() -> None:
    states = {
        deploy.Group.SHARED: deploy.summarize([_stack("DnsStack", _marker(_A))]),
        deploy.Group.PROD: deploy.summarize([_stack("Hsa-prod-WebStack", _marker(_A))]),
        deploy.Group.DEV: deploy.summarize([_stack("Hsa-dev-WebStack", _marker(_B, True, "f3a1c0"))]),
    }

    text = "\n".join(deploy.render_status(states, "local: main @ aaaaaaa", _FakeHistory()))

    assert "dev is 1 commit ahead of prod." in text
    assert "The shared stacks match prod." in text
    assert "dev runs uncommitted changes (+dirty f3a1c0)." in text
