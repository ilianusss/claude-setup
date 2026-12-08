.DEFAULT_GOAL := sync
.PHONY: sync restore-model-keys stats stats-refresh stats-backfill stats-test

# The keys the settings.json clean filter strips. A stash or pull writes the
# filtered file, so they are saved here before the pull and merged back after.
MODEL_KEYS := .git/settings-model-keys.json

# Switch to main and fast-forward it, keeping local changes and the model keys.
sync:
	@test ! -e $(MODEL_KEYS) || { echo "$(MODEL_KEYS) is left from a failed sync: fix settings.json, then run make restore-model-keys"; exit 1; }
	git checkout main
	jq '{model, effortLevel, modelSettings} | with_entries(select(.value != null))' settings.json > $(MODEL_KEYS) || { rm -f $(MODEL_KEYS); exit 1; }
	git pull --ff-only --autostash
	@$(MAKE) --no-print-directory restore-model-keys

restore-model-keys:
	@jq -s '.[0] + .[1]' settings.json $(MODEL_KEYS) > $(MODEL_KEYS).tmp || { rm -f $(MODEL_KEYS).tmp; echo "settings.json is not valid JSON (stash conflict?): fix it, then run make restore-model-keys"; exit 1; }
	@mv $(MODEL_KEYS).tmp settings.json
	@rm $(MODEL_KEYS)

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
