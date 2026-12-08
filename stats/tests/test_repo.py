import unittest

from support import git, init_repo, load, temporary_directory

repo = load("repo")


def no_alias(host):
    return host


class NormaliseRemoteTest(unittest.TestCase):
    def normalise(self, url, resolve_host=no_alias):
        return repo.normalise_remote(url, resolve_host)

    def test_keeps_host_and_path_of_an_https_url(self):
        self.assertEqual(self.normalise("https://github.com/ilianusss/claude-skin.git"), "github.com/ilianusss/claude-skin")

    def test_drops_the_credentials_of_an_https_url(self):
        self.assertEqual(self.normalise("https://user:token@gitlab.com/kesta-app/kesta"), "gitlab.com/kesta-app/kesta")

    def test_reads_an_scp_like_ssh_remote(self):
        self.assertEqual(self.normalise("git@gitlab.com:kesta-app/kesta.git"), "gitlab.com/kesta-app/kesta")

    def test_reads_an_scp_like_remote_without_a_user(self):
        self.assertEqual(self.normalise("github.com:ricoleabricot/puff.git"), "github.com/ricoleabricot/puff")

    def test_reads_an_ssh_url_with_a_port(self):
        self.assertEqual(self.normalise("ssh://git@gitlab.example.com:2222/team/app.git/"), "gitlab.example.com/team/app")

    def test_keeps_every_level_of_nested_gitlab_groups(self):
        self.assertEqual(
            self.normalise("git@gitlab.cri.epita.fr:ing/majeures/mti/obs/t17.git"),
            "gitlab.cri.epita.fr/ing/majeures/mti/obs/t17",
        )

    def test_lowercases_the_host(self):
        self.assertEqual(self.normalise("https://GitHub.com/Owner/Repo"), "github.com/Owner/Repo")

    def test_resolves_an_ssh_alias_to_its_host(self):
        aliases = {"gitlab-nouveau": "gitlab.com"}

        slug = self.normalise("git@gitlab-nouveau:wiremind/minirail.git", lambda host: aliases.get(host, host))

        self.assertEqual(slug, "gitlab.com/wiremind/minirail")

    def test_does_not_resolve_the_host_of_an_https_url(self):
        slug = self.normalise("https://gitlab-nouveau/wiremind/minirail", lambda host: "elsewhere.com")

        self.assertEqual(slug, "gitlab-nouveau/wiremind/minirail")

    def test_returns_none_for_a_local_path(self):
        self.assertIsNone(self.normalise("/srv/git/project.git"))

    def test_returns_none_for_a_url_without_a_path(self):
        self.assertIsNone(self.normalise("https://github.com/"))


class RepoIdentityTest(unittest.TestCase):
    def test_names_the_remote_and_the_root_of_a_repo(self):
        root = init_repo(temporary_directory(self) / "app", remote="git@github.com:me/app.git")
        (root / "src").mkdir()

        self.assertEqual(repo.repo_identity(root / "src"), {"repo": "github.com/me/app", "root": str(root)})

    def test_folds_a_worktree_into_its_main_repo(self):
        root = init_repo(temporary_directory(self) / "app", remote="https://github.com/me/app")
        (root / "README").write_text("x")
        git(root, "add", "README")
        git(root, "commit", "-qm", "init")
        worktree = root / ".claude" / "worktrees" / "feature"
        git(root, "worktree", "add", "-q", str(worktree))

        self.assertEqual(repo.repo_identity(worktree), {"repo": "github.com/me/app", "root": str(root)})

    def test_finds_the_repo_of_a_worktree_folder_that_no_longer_exists(self):
        root = init_repo(temporary_directory(self) / "app", remote="https://github.com/me/app")
        removed = root / ".claude" / "worktrees" / "removed"

        self.assertEqual(repo.repo_identity(removed), {"repo": "github.com/me/app", "root": str(root)})

    def test_keeps_the_root_without_a_remote(self):
        root = init_repo(temporary_directory(self) / "notes")

        self.assertEqual(repo.repo_identity(root), {"repo": None, "root": str(root)})

    def test_returns_nulls_outside_any_repo(self):
        self.assertEqual(repo.repo_identity(temporary_directory(self)), {"repo": None, "root": None})


if __name__ == "__main__":
    unittest.main()
