import unittest
from datetime import datetime, timezone

from support import HOOKS_DIR, init_repo, load, read_jsonl, run_script, temporary_directory

log_skill = load("log_skill")

NOW = datetime(2026, 12, 8, 9, 30, 12, 345678, tzinfo=timezone.utc)


class LogSkillTest(unittest.TestCase):
    def setUp(self):
        self.data_dir = temporary_directory(self) / "data"
        self.cwd = init_repo(temporary_directory(self) / "app", remote="git@github.com:me/app.git")

    def logged(self):
        return read_jsonl(self.data_dir / "skill-usage")

    def test_logs_a_skill_claude_loaded_with_its_repo(self):
        event = {
            "hook_event_name": "PostToolUse",
            "cwd": str(self.cwd),
            "session_id": "s1",
            "agent_type": "Explore",
            "tool_input": {"skill": "writing-tests-first"},
        }

        log_skill.log_skill(event, self.data_dir, NOW)

        self.assertEqual(
            self.logged(),
            [
                {
                    "ts": "2026-12-08T09:30:12+00:00",
                    "skill": "writing-tests-first",
                    "trigger": "model",
                    "source": None,
                    "repo": "github.com/me/app",
                    "root": str(self.cwd),
                    "agent": "Explore",
                    "session_id": "s1",
                }
            ],
        )

    def test_logs_a_skill_typed_with_a_slash_and_its_source(self):
        event = {
            "hook_event_name": "UserPromptExpansion",
            "cwd": str(self.cwd),
            "session_id": "s1",
            "command_name": "code-review",
            "command_source": "plugin",
        }

        log_skill.log_skill(event, self.data_dir, NOW)

        self.assertEqual(
            [(line["skill"], line["trigger"], line["source"], line["agent"]) for line in self.logged()],
            [("code-review", "user", "plugin", None)],
        )

    def test_ignores_an_mcp_prompt_expansion(self):
        event = {"hook_event_name": "UserPromptExpansion", "expansion_type": "mcp_prompt", "cwd": str(self.cwd), "session_id": "s1"}

        log_skill.log_skill(event, self.data_dir, NOW)

        self.assertEqual(self.logged(), [])

    def test_writes_to_the_file_of_the_month(self):
        event = {"hook_event_name": "PostToolUse", "cwd": str(self.cwd), "session_id": "s1", "tool_input": {"skill": "x"}}

        log_skill.log_skill(event, self.data_dir, NOW)

        self.assertEqual([path.name for path in (self.data_dir / "skill-usage").iterdir()], ["2026-12.jsonl"])

    def test_reports_a_malformed_event_in_one_line(self):
        result = run_script(HOOKS_DIR / "log_skill.py", input='{"hook_event_name": "PostToolUse"}')

        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertRegex(result.stderr, r"\ASkill use not logged: [^\n]+\n\Z")


if __name__ == "__main__":
    unittest.main()
