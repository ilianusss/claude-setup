.DEFAULT_GOAL := sync
.PHONY: sync stats stats-refresh stats-backfill stats-test

# Switch to main and fast-forward it. --autostash stashes local changes
# (such as the model keys the settings.json filter strips) and restores them.
sync:
	git checkout main
	git pull --ff-only --autostash

# Build the personal stats dashboard, syncing only what changed on GitHub and GitLab, and open it.
stats:
	open "$$(python3 stats/dashboard/build.py)"

# The same, fetching every pull request and merge request again.
stats-refresh:
	open "$$(python3 stats/dashboard/build.py --refresh)"

# Log the sessions and skill uses of the transcripts Claude Code still keeps; run once after install.
stats-backfill:
	python3 stats/hooks/log_session.py --backfill

stats-test:
	python3 -m unittest discover -s stats/tests
	node --test stats/tests/
