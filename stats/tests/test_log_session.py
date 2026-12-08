import json
import unittest

from support import HOOKS_DIR, init_repo, load, read_jsonl, run_script, temporary_directory, write_jsonl

log_session = load("log_session")

SESSION_ID = "11111111-2222-3333-4444-555555555555"


def user_line(content, timestamp="2026-12-01T10:00:00.000Z", **fields):
    return {"type": "user", "timestamp": timestamp, "message": {"role": "user", "content": content}, **fields}


def assistant_line(message_id, content=(), model="claude-opus-5-5", usage=None, timestamp="2026-12-01T10:00:05.000Z", effort=None):
    line = {
        "type": "assistant",
        "timestamp": timestamp,
        "message": {"id": message_id, "model": model, "content": list(content), "usage": usage or {}},
    }
    return line if effort is None else {**line, "effort": effort}


def tool_use(tool_use_id, name, tool_input=None):
    return {"type": "tool_use", "id": tool_use_id, "name": name, "input": tool_input or {}}


def usage(input_tokens, output_tokens, cache_read, cache_creation):
    return {
        "input_tokens": input_tokens,
        "output_tokens": output_tokens,
        "cache_read_input_tokens": cache_read,
        "cache_creation_input_tokens": cache_creation,
    }


def cost_state(model_usage, total_cost=0.0, lines_added=0, lines_removed=0):
    return {
        "type": "cost-state",
        "totalCostUSD": total_cost,
        "totalLinesAdded": lines_added,
        "totalLinesRemoved": lines_removed,
        "modelUsage": model_usage,
    }


def model_usage(input_tokens, output_tokens, cache_read, cache_creation):
    return {
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "cacheReadInputTokens": cache_read,
        "cacheCreationInputTokens": cache_creation,
    }


class Workspace:
    def __init__(self, test):
        self.root = temporary_directory(test)
        self.repo = init_repo(self.root / "app", remote="git@github.com:me/app.git")
        self.projects = self.root / "config" / "projects"
        self.data_dir = self.root / "data"

    def transcript(self, lines, session_id=SESSION_ID, cwd=None, project="-app"):
        cwd = str(cwd or self.repo)
        path = self.projects / project / f"{session_id}.jsonl"
        write_jsonl(path, [{"cwd": cwd, **line} if isinstance(line, dict) and "timestamp" in line else line for line in lines])
        return path

    def subagent(self, agent_id, agent_type, lines, session_id=SESSION_ID, project="-app"):
        folder = self.projects / project / session_id / "subagents"
        write_jsonl(folder / f"agent-{agent_id}.jsonl", lines)
        (folder / f"agent-{agent_id}.meta.json").write_text(json.dumps({"agentType": agent_type}))

    def summary(self, lines, cwd=None):
        path = self.transcript(lines, cwd=cwd)
        return log_session.session_summary(path, log_session.read_jsonl(path))

    def sessions(self):
        return read_jsonl(self.data_dir / "claude-usage")

    def skills(self):
        return read_jsonl(self.data_dir / "skill-usage")


class RepoFieldsTest(unittest.TestCase):
    def test_names_the_remote_and_root_of_the_session_folder(self):
        workspace = Workspace(self)
        (workspace.repo / "src").mkdir()

        summary = workspace.summary([user_line("hello")], cwd=workspace.repo / "src")

        self.assertEqual((summary["repo"], summary["root"]), ("github.com/me/app", str(workspace.repo)))

    def test_leaves_repo_and_root_null_outside_git(self):
        workspace = Workspace(self)
        (workspace.root / "notes").mkdir()

        summary = workspace.summary([user_line("hello")], cwd=workspace.root / "notes")

        self.assertEqual((summary["repo"], summary["root"]), (None, None))


class TokenCountersTest(unittest.TestCase):
    def test_takes_the_models_cost_and_lines_from_the_last_cost_state(self):
        summary = Workspace(self).summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=usage(1, 1, 1, 1)),
                cost_state({"claude-opus-5-5": model_usage(1, 2, 3, 4)}, total_cost=0.1),
                cost_state(
                    {"claude-opus-5-5": model_usage(18, 4677, 502159, 51518), "<synthetic>": model_usage(0, 0, 0, 0)},
                    total_cost=0.606249,
                    lines_added=120,
                    lines_removed=14,
                ),
            ]
        )

        self.assertEqual(
            summary["models"],
            {"claude-opus-5-5": {"input": 18, "output": 4677, "cache_read": 502159, "cache_creation": 51518}},
        )
        self.assertEqual((summary["cost_usd"], summary["lines_added"], summary["lines_removed"]), (0.6062, 120, 14))

    def test_sums_usage_once_per_message_id_across_main_and_subagent_transcripts_without_cost_state(self):
        workspace = Workspace(self)
        write_jsonl(
            workspace.projects / "-app" / SESSION_ID / "subagents" / "agent-a1.jsonl",
            [
                assistant_line("msg_3", model="claude-haiku-5", usage=usage(5, 6, 7, 8)),
                assistant_line("msg_3", model="claude-haiku-5", usage=usage(5, 6, 7, 8)),
            ],
        )

        summary = workspace.summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=usage(1, 10, 100, 1000)),
                assistant_line("msg_1", usage=usage(1, 10, 100, 1000)),
                assistant_line("msg_2", usage=usage(2, 20, 200, 2000)),
                assistant_line("msg_4", model="<synthetic>", usage=usage(9, 9, 9, 9)),
            ]
        )

        self.assertEqual(
            summary["models"],
            {
                "claude-haiku-5": {"input": 5, "output": 6, "cache_read": 7, "cache_creation": 8},
                "claude-opus-5-5": {"input": 3, "output": 30, "cache_read": 300, "cache_creation": 3000},
            },
        )

    def test_leaves_cost_and_lines_null_without_cost_state(self):
        summary = Workspace(self).summary([user_line("hello")])

        self.assertEqual((summary["cost_usd"], summary["lines_added"], summary["lines_removed"]), (None, None, None))


class EffortCountersTest(unittest.TestCase):
    def test_sums_output_tokens_per_model_and_effort_once_per_message_id_across_main_and_subagent_transcripts(self):
        workspace = Workspace(self)
        write_jsonl(
            workspace.projects / "-app" / SESSION_ID / "subagents" / "agent-a1.jsonl",
            [
                assistant_line("msg_3", model="claude-sonnet-5-5", usage=usage(5, 6, 7, 8), effort="medium"),
                assistant_line("msg_3", model="claude-sonnet-5-5", usage=usage(5, 6, 7, 8), effort="medium"),
            ],
        )

        summary = workspace.summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=usage(1, 10, 100, 1000), effort="high"),
                assistant_line("msg_1", usage=usage(1, 10, 100, 1000), effort="high"),
                assistant_line("msg_2", usage=usage(2, 20, 200, 2000), effort="high"),
                assistant_line("msg_4", usage=usage(2, 40, 200, 2000), effort="max"),
                cost_state({"claude-opus-5-5": model_usage(1, 2, 3, 4)}),
            ]
        )

        self.assertEqual(
            summary["output_by_effort"],
            {"claude-opus-5-5": {"high": 30, "max": 40}, "claude-sonnet-5-5": {"medium": 6}},
        )

    def test_leaves_out_replies_without_an_effort_and_synthetic_replies(self):
        summary = Workspace(self).summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=usage(1, 10, 100, 1000), effort="high"),
                assistant_line("msg_2", usage=usage(1, 20, 100, 1000)),
                assistant_line("msg_3", model="<synthetic>", usage=usage(0, 40, 0, 0), effort="high"),
            ]
        )

        self.assertEqual(summary["output_by_effort"], {"claude-opus-5-5": {"high": 10}})

    def test_logs_no_effort_when_no_reply_carries_one(self):
        summary = Workspace(self).summary([user_line("hello"), assistant_line("msg_1", usage=usage(1, 10, 100, 1000))])

        self.assertEqual(summary["output_by_effort"], {})

    def test_leaves_out_replies_whose_effort_is_not_a_label(self):
        summary = Workspace(self).summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=usage(1, 10, 100, 1000), effort="high"),
                {**assistant_line("msg_2", usage=usage(1, 20, 100, 1000)), "effort": 3},
                assistant_line("msg_3", usage=usage(1, 40, 100, 1000), effort=""),
            ]
        )

        self.assertEqual(summary["output_by_effort"], {"claude-opus-5-5": {"high": 10}})

    def test_still_logs_the_session_when_a_subagent_transcript_vanished_before_it_was_read(self):
        workspace = Workspace(self)
        subagents = workspace.projects / "-app" / SESSION_ID / "subagents"
        write_jsonl(subagents / "agent-a1.jsonl", [assistant_line("msg_2", usage=usage(1, 6, 0, 0), effort="medium")])
        (subagents / "agent-a2.jsonl").symlink_to(subagents / "deleted.jsonl")

        summary = workspace.summary([user_line("hello"), assistant_line("msg_1", usage=usage(1, 10, 100, 1000), effort="high")])

        self.assertEqual(summary["output_by_effort"], {"claude-opus-5-5": {"high": 10, "medium": 6}})


class ActivityCountersTest(unittest.TestCase):
    def test_counts_only_the_prompts_a_person_typed(self):
        summary = Workspace(self).summary(
            [
                user_line("a typed prompt"),
                user_line([{"type": "text", "text": "a prompt with an image"}, {"type": "image"}]),
                user_line("injected context", isMeta=True),
                user_line("a subagent prompt", isSidechain=True),
                user_line([{"type": "tool_result", "tool_use_id": "toolu_1", "content": "output"}]),
            ]
        )

        self.assertEqual(summary["prompts"], 2)

    def test_does_not_count_a_compact_summary_as_a_prompt(self):
        summary = Workspace(self).summary([user_line("a typed prompt"), user_line("the summary", isCompactSummary=True)])

        self.assertEqual(summary["prompts"], 1)

    def test_counts_a_line_with_an_origin_only_when_a_human_typed_it(self):
        summary = Workspace(self).summary(
            [
                user_line("a typed prompt", origin={"kind": "human"}),
                user_line("a background task ended", origin={"kind": "task-notification"}),
                user_line("a subagent report", origin={"kind": "peer"}),
            ]
        )

        self.assertEqual(summary["prompts"], 1)

    def test_does_not_count_local_command_output_without_an_origin(self):
        summary = Workspace(self).summary(
            [
                user_line("<command-name>/model</command-name>"),
                user_line("<local-command-stdout>Set model</local-command-stdout>"),
            ]
        )

        self.assertEqual(summary["prompts"], 1)

    def test_does_not_count_a_task_notification_without_an_origin(self):
        summary = Workspace(self).summary(
            [user_line("a typed prompt"), user_line("<task-notification><status>done</status></task-notification>")]
        )

        self.assertEqual(summary["prompts"], 1)

    def test_counts_a_typed_skill_command_once_and_not_its_expansion(self):
        summary = Workspace(self).summary(
            [
                user_line("<command-message>core:docs</command-message>", origin={"kind": "human"}),
                user_line([{"type": "text", "text": "the skill body"}], isMeta=True),
            ]
        )

        self.assertEqual(summary["prompts"], 1)

    def test_counts_tool_uses_by_name_once_per_id(self):
        summary = Workspace(self).summary(
            [
                assistant_line("msg_1", [tool_use("toolu_1", "Bash"), tool_use("toolu_2", "Read")]),
                assistant_line("msg_1", [tool_use("toolu_1", "Bash")]),
                assistant_line("msg_2", [{"type": "text", "text": "done"}, tool_use("toolu_3", "Bash")]),
            ]
        )

        self.assertEqual(summary["tools"], {"Bash": 2, "Read": 1})

    def test_counts_mcp_tools_per_server(self):
        summary = Workspace(self).summary(
            [
                assistant_line(
                    "msg_1",
                    [
                        tool_use("toolu_1", "mcp__claude_ai_Gmail__search"),
                        tool_use("toolu_2", "mcp__context7__query-docs"),
                        tool_use("toolu_3", "mcp__context7__resolve-library-id"),
                        tool_use("toolu_4", "Bash"),
                    ],
                )
            ]
        )

        self.assertEqual(summary["tools"], {"Bash": 1, "mcp:claude_ai_Gmail": 1, "mcp:context7": 2})

    def test_counts_subagents_by_type_from_their_meta_files(self):
        workspace = Workspace(self)
        subagents = workspace.projects / "-app" / SESSION_ID / "subagents"
        subagents.mkdir(parents=True)
        (subagents / "agent-a1.meta.json").write_text(json.dumps({"agentType": "Explore"}))
        (subagents / "agent-a2.meta.json").write_text(json.dumps({"agentType": "Explore"}))
        (subagents / "agent-a3.meta.json").write_text(json.dumps({"agentType": "core:design-reviewer"}))
        (subagents / "agent-a4.meta.json").write_text("{not json")

        summary = workspace.summary([assistant_line("msg_1", [tool_use("toolu_1", "Agent", {"subagent_type": "Plan"})])])

        self.assertEqual(summary["subagents"], {"Explore": 2, "core:design-reviewer": 1})

    def test_counts_subagents_from_agent_and_task_tool_uses_without_a_subagents_folder(self):
        summary = Workspace(self).summary(
            [
                assistant_line(
                    "msg_1",
                    [
                        tool_use("toolu_1", "Agent", {"subagent_type": "Explore"}),
                        tool_use("toolu_2", "Task", {"subagent_type": "Explore"}),
                        tool_use("toolu_3", "Agent", {"prompt": "no type"}),
                    ],
                )
            ]
        )

        self.assertEqual(summary["subagents"], {"Explore": 2, "general-purpose": 1})


def cached_usage(input_tokens, cache_read, five_minutes=0, one_hour=0, output_tokens=10):
    return {
        **usage(input_tokens, output_tokens, cache_read, five_minutes + one_hour),
        "cache_creation": {"ephemeral_5m_input_tokens": five_minutes, "ephemeral_1h_input_tokens": one_hour},
    }


class CacheAndContextTest(unittest.TestCase):
    def test_sums_the_cache_writes_of_each_model_per_ttl_once_per_reply_subagents_included(self):
        workspace = Workspace(self)
        workspace.subagent("a1", "Explore", [assistant_line("msg_3", model="claude-haiku-5-5", usage=cached_usage(1, 0, five_minutes=300))])

        summary = workspace.summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=cached_usage(2, 0, one_hour=1000)),
                assistant_line("msg_1", usage=cached_usage(2, 0, one_hour=1000)),
                assistant_line("msg_2", usage=cached_usage(2, 1000, five_minutes=20, one_hour=50)),
            ]
        )

        self.assertEqual(summary["cache_writes"], {"claude-haiku-5-5": {"5m": 300, "1h": 0}, "claude-opus-5-5": {"5m": 20, "1h": 1050}})

    def test_measures_the_context_of_the_main_conversation_only(self):
        workspace = Workspace(self)
        workspace.subagent("a1", "Explore", [assistant_line("msg_9", usage=cached_usage(0, 900000, one_hour=10))])

        summary = workspace.summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=cached_usage(5, 0, one_hour=20000)),
                assistant_line("msg_2", usage=cached_usage(3, 20000, one_hour=7000)),
                assistant_line("msg_3", usage=cached_usage(2, 27000, one_hour=1000)),
            ]
        )

        self.assertEqual(summary["context"], {"start": 20005, "peak": 28002, "total": 20005 + 27003 + 28002, "replies": 3})

    def test_records_a_reply_that_wrote_most_of_its_context_to_the_cache_again_as_a_recache(self):
        summary = Workspace(self).summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=cached_usage(5, 0, one_hour=30000), timestamp="2026-12-01T10:00:00Z"),
                assistant_line("msg_2", usage=cached_usage(3, 30000, one_hour=500), timestamp="2026-12-01T10:02:00Z"),
                assistant_line("msg_3", usage=cached_usage(3, 0, one_hour=30500), timestamp="2026-12-01T11:32:00Z"),
            ]
        )

        self.assertEqual(
            summary["recaches"],
            [{"ts": "2026-12-01T11:32:00+00:00", "model": "claude-opus-5-5", "tokens": 30500, "idle_s": 5400}],
        )

    def test_records_neither_the_first_reply_nor_a_small_write_as_a_recache(self):
        summary = Workspace(self).summary(
            [
                user_line("hello"),
                assistant_line("msg_1", usage=cached_usage(5, 0, one_hour=30000)),
                assistant_line("msg_2", usage=cached_usage(3, 30000, one_hour=14000)),
            ]
        )

        self.assertEqual(summary["recaches"], [])

    def test_leaves_the_context_null_without_any_reply_usage(self):
        summary = Workspace(self).summary([user_line("hello")])

        self.assertEqual((summary["context"], summary["recaches"], summary["cache_writes"]), (None, [], {}))


class SessionFieldsTest(unittest.TestCase):
    def test_reads_start_and_end_as_utc_seconds_from_the_earliest_and_latest_timestamps(self):
        summary = Workspace(self).summary(
            [
                user_line("hello", timestamp="2026-12-01T10:02:03.456Z"),
                assistant_line("msg_1", timestamp="2026-12-01T10:41:55.999Z"),
                user_line("again", timestamp="2026-12-01T10:30:00.000Z"),
            ]
        )

        self.assertEqual((summary["start"], summary["end"]), ("2026-12-01T10:02:03+00:00", "2026-12-01T10:41:55+00:00"))

    def test_takes_the_most_frequent_branch_and_the_last_version_and_entrypoint(self):
        summary = Workspace(self).summary(
            [
                user_line("a", gitBranch="main", version="2.1.300", entrypoint="cli"),
                user_line("b", gitBranch="feat/x", version="2.1.330", entrypoint="sdk-cli"),
                user_line("c", gitBranch="feat/x"),
            ]
        )

        self.assertEqual(
            (summary["branch"], summary["version"], summary["entrypoint"]), ("feat/x", "2.1.330", "sdk-cli")
        )

    def test_leaves_branch_null_on_a_detached_head(self):
        summary = Workspace(self).summary([user_line("a", gitBranch="HEAD")])

        self.assertIsNone(summary["branch"])

    def test_skips_malformed_lines(self):
        summary = Workspace(self).summary(
            [
                "{truncated",
                "[1, 2]",
                {"type": "assistant", "timestamp": "2026-12-01T10:00:01Z", "message": "not an object"},
                {"type": "system", "timestamp": "not a date"},
                user_line("hello"),
            ]
        )

        self.assertEqual((summary["prompts"], summary["start"]), (1, "2026-12-01T10:00:00+00:00"))

    def test_never_copies_content_tool_inputs_or_paths_into_the_summary(self):
        workspace = Workspace(self)
        summary = workspace.summary(
            [
                user_line("SECRET_PROMPT"),
                assistant_line(
                    "msg_1",
                    [{"type": "text", "text": "SECRET_ANSWER"}, tool_use("toolu_1", "Read", {"file_path": "/SECRET_PATH"})],
                ),
                user_line([{"type": "tool_result", "tool_use_id": "toolu_1", "content": "SECRET_OUTPUT"}]),
            ],
            cwd=workspace.repo / "SECRET_FOLDER",
        )

        self.assertNotIn("SECRET", json.dumps(summary))


class SessionEndTest(unittest.TestCase):
    def setUp(self):
        self.workspace = Workspace(self)

    def end_session(self, transcript_path):
        log_session.log_session_end({"session_id": SESSION_ID, "transcript_path": str(transcript_path)}, self.workspace.data_dir)

    def test_appends_the_summary_to_the_month_file_of_the_session_start(self):
        path = self.workspace.transcript(
            [user_line("hello", timestamp="2026-11-30T23:59:00Z"), assistant_line("msg_1", timestamp="2026-12-01T00:10:00Z")]
        )

        self.end_session(path)

        log = self.workspace.data_dir / "claude-usage" / "2026-11.jsonl"
        self.assertEqual(
            [(line["session_id"], line["repo"]) for line in map(json.loads, log.read_text().splitlines())],
            [(SESSION_ID, "github.com/me/app")],
        )

    def test_logs_a_session_outside_any_repo(self):
        (self.workspace.root / "notes").mkdir()
        path = self.workspace.transcript([user_line("hello")], cwd=self.workspace.root / "notes")

        self.end_session(path)

        self.assertEqual([line["repo"] for line in self.workspace.sessions()], [None])

    def test_writes_nothing_when_the_transcript_is_missing(self):
        self.end_session(self.workspace.projects / "-app" / "missing.jsonl")

        self.assertEqual(self.workspace.sessions(), [])

    def test_writes_nothing_for_a_transcript_without_timestamps(self):
        path = self.workspace.transcript([{"type": "summary"}])

        self.end_session(path)

        self.assertEqual(self.workspace.sessions(), [])


class CommandLineTest(unittest.TestCase):
    def test_reports_a_malformed_hook_event_in_one_line(self):
        result = run_script(HOOKS_DIR / "log_session.py", input="{}")

        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertEqual(result.stderr, "Claude usage not logged: KeyError('transcript_path')\n")

    def test_reports_a_hook_input_that_is_not_json_in_one_line(self):
        result = run_script(HOOKS_DIR / "log_session.py", input="not json")

        self.assertEqual(result.returncode, 1)
        self.assertRegex(result.stderr, r"\AClaude usage not logged: [^\n]+\n\Z")


class SessionBackfillTest(unittest.TestCase):
    def setUp(self):
        self.workspace = Workspace(self)

    def backfill(self):
        return log_session.backfill(self.workspace.data_dir, self.workspace.projects)

    def test_logs_every_session_of_every_project(self):
        (self.workspace.root / "notes").mkdir()
        self.workspace.transcript([user_line("a")], session_id="session-a")
        self.workspace.transcript([user_line("b")], session_id="session-b", cwd=self.workspace.root / "notes", project="-notes")

        added = self.backfill()

        self.assertEqual(added["sessions"], 2)
        self.assertEqual(
            sorted((line["session_id"], line["repo"]) for line in self.workspace.sessions()),
            [("session-a", "github.com/me/app"), ("session-b", None)],
        )

    def test_skips_sessions_already_logged_up_to_their_last_timestamp(self):
        self.workspace.transcript([user_line("a", timestamp="2026-12-01T10:00:00Z")], session_id="logged")
        write_jsonl(self.workspace.data_dir / "claude-usage" / "2026-12.jsonl", [{"session_id": "logged", "end": "2026-12-01T10:00:00+00:00"}])

        self.assertEqual(self.backfill()["sessions"], 0)

    def test_logs_again_a_session_that_went_on_after_it_was_logged(self):
        self.workspace.transcript([user_line("a", timestamp="2026-12-01T11:00:00Z")], session_id="resumed")
        write_jsonl(self.workspace.data_dir / "claude-usage" / "2026-12.jsonl", [{"session_id": "resumed", "end": "2026-12-01T10:00:00+00:00"}])

        self.assertEqual(self.backfill()["sessions"], 1)

    def test_adds_nothing_when_run_twice(self):
        self.workspace.transcript([user_line("a"), assistant_line("msg_1", [tool_use("toolu_1", "Skill", {"skill": "x"})])])
        self.backfill()

        self.assertEqual(self.backfill(), {"sessions": 0, "skills": 0})
        self.assertEqual((len(self.workspace.sessions()), len(self.workspace.skills())), (1, 1))


class SkillBackfillTest(unittest.TestCase):
    def setUp(self):
        self.workspace = Workspace(self)

    def backfill(self):
        return log_session.backfill(self.workspace.data_dir, self.workspace.projects)

    def test_logs_each_skill_claude_loaded_in_the_main_conversation(self):
        self.workspace.transcript(
            [
                user_line("a"),
                assistant_line(
                    "msg_1",
                    [tool_use("toolu_1", "Skill", {"skill": "writing-tests-first"}), tool_use("toolu_2", "Bash")],
                    timestamp="2026-12-01T10:00:05.900Z",
                ),
                assistant_line("msg_1", [tool_use("toolu_1", "Skill", {"skill": "writing-tests-first"})]),
            ]
        )

        added = self.backfill()

        self.assertEqual(added["skills"], 1)
        self.assertEqual(
            self.workspace.skills(),
            [
                {
                    "ts": "2026-12-01T10:00:05+00:00",
                    "skill": "writing-tests-first",
                    "trigger": "model",
                    "source": None,
                    "repo": "github.com/me/app",
                    "root": str(self.workspace.repo),
                    "agent": None,
                    "session_id": SESSION_ID,
                }
            ],
        )

    def test_names_the_subagent_that_loaded_a_skill(self):
        self.workspace.transcript([user_line("a")])
        self.workspace.subagent(
            "a1", "Explore", [assistant_line("msg_2", [tool_use("toolu_9", "Skill", {"skill": "writing-readmes"})], timestamp="2026-12-01T10:01:00Z")]
        )

        self.backfill()

        self.assertEqual([(line["skill"], line["agent"]) for line in self.workspace.skills()], [("writing-readmes", "Explore")])

    def test_skips_a_session_whose_skills_were_already_logged_live(self):
        self.workspace.transcript([user_line("a"), assistant_line("msg_1", [tool_use("toolu_1", "Skill", {"skill": "x"})])])
        write_jsonl(self.workspace.data_dir / "skill-usage" / "2026-12.jsonl", [{"session_id": SESSION_ID, "skill": "x", "ts": "2026-12-01T10:00:09+00:00"}])

        self.assertEqual(self.backfill()["skills"], 0)

    def test_ignores_a_skill_tool_use_without_a_skill_name(self):
        self.workspace.transcript([user_line("a"), assistant_line("msg_1", [tool_use("toolu_1", "Skill", {"args": "x"})])])

        self.assertEqual(self.backfill()["skills"], 0)


if __name__ == "__main__":
    unittest.main()
