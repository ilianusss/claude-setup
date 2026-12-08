import unittest

from support import git, init_repo, load, temporary_directory

git_log = load("git_log")


def commit(repo, name, content, email="me@example.com", date="2026-12-01T10:00:00+00:00", binary=False, author="Me"):
    path = repo / name
    if binary:
        path.write_bytes(content)
    else:
        path.write_text(content)
    git(repo, "add", name)
    git(
        repo,
        "-c", f"user.email={email}",
        "-c", f"user.name={author}",
        "commit", "-qm", f"change {name}",
        f"--date={date}",
    )


class MyCommitsTest(unittest.TestCase):
    def setUp(self):
        self.repo = init_repo(temporary_directory(self) / "app", remote="git@github.com:me/app.git")

    def commits(self):
        return git_log.my_commits([str(self.repo)])

    def test_lists_my_commits_with_their_repo_time_and_lines(self):
        commit(self.repo, "a.txt", "one\ntwo\n", date="2026-12-01T10:00:00+01:00")

        [mine] = self.commits()

        self.assertEqual(
            {key: mine[key] for key in ("repo", "root", "authoredAt", "additions", "deletions")},
            {"repo": "github.com/me/app", "root": str(self.repo), "authoredAt": "2026-12-01T10:00:00+01:00", "additions": 2, "deletions": 0},
        )
        self.assertRegex(mine["sha"], r"\A[0-9a-f]{40}\Z")

    def test_counts_deleted_lines(self):
        commit(self.repo, "a.txt", "one\ntwo\n")
        commit(self.repo, "a.txt", "one\n")

        self.assertEqual(sorted((c["additions"], c["deletions"]) for c in self.commits()), [(0, 1), (2, 0)])

    def test_leaves_out_commits_by_someone_else(self):
        commit(self.repo, "a.txt", "one\n")
        commit(self.repo, "b.txt", "two\n", email="other@example.com", author="Other")

        self.assertEqual(len(self.commits()), 1)

    def test_counts_commits_claude_wrote_from_claude_ai_code(self):
        commit(self.repo, "a.txt", "one\n", author="Claude", email="noreply@anthropic.com")

        self.assertEqual(len(self.commits()), 1)

    def test_counts_commits_made_on_github_under_my_login(self):
        commit(self.repo, "a.txt", "one\n", email="123+me@users.noreply.github.com")
        commit(self.repo, "b.txt", "two\n", email="me@users.noreply.github.com")
        commit(self.repo, "c.txt", "three\n", email="456+notme@users.noreply.github.com", author="Not Me")

        self.assertEqual(len(git_log.my_commits([str(self.repo)], github_login="Me")), 2)

    def test_counts_commits_under_my_name_from_a_misconfigured_email(self):
        commit(self.repo, "a.txt", "one\n", email="me@laptop.home")

        self.assertEqual(len(self.commits()), 1)

    def test_counts_a_binary_file_as_no_line(self):
        commit(self.repo, "a.bin", b"\x00\x01\x02", binary=True)

        self.assertEqual([(c["additions"], c["deletions"]) for c in self.commits()], [(0, 0)])

    def test_reads_every_branch_and_leaves_out_merge_commits(self):
        commit(self.repo, "a.txt", "one\n")
        git(self.repo, "checkout", "-qb", "feature")
        commit(self.repo, "b.txt", "two\n")
        git(self.repo, "checkout", "-q", "main")
        commit(self.repo, "c.txt", "three\n")
        git(self.repo, "merge", "-q", "--no-edit", "feature")
        git(self.repo, "checkout", "-qb", "unmerged")
        commit(self.repo, "d.txt", "four\n")
        git(self.repo, "checkout", "-q", "main")

        self.assertEqual(len(self.commits()), 4)

    def test_lists_a_commit_once_when_two_roots_share_it(self):
        commit(self.repo, "a.txt", "one\n")

        self.assertEqual(len(git_log.my_commits([str(self.repo), str(self.repo)])), 1)

    def test_skips_a_root_that_no_longer_exists(self):
        self.assertEqual(git_log.my_commits([str(self.repo.parent / "gone")]), [])

    def test_names_no_repo_for_a_root_without_a_remote(self):
        local = init_repo(temporary_directory(self) / "notes")
        commit(local, "a.txt", "one\n")

        self.assertEqual([c["repo"] for c in git_log.my_commits([str(local)])], [None])


if __name__ == "__main__":
    unittest.main()
