DOTPATH    := $(realpath $(dir $(lastword $(MAKEFILE_LIST))))
CANDIDATES := $(wildcard .??*)
EXCLUSIONS := .DS_Store .git .gitmodules .gitignore .github .claude
DOTFILES   := $(filter-out $(EXCLUSIONS), $(CANDIDATES))

# OS detection
UNAME := $(shell uname -s | tr '[:upper:]' '[:lower:]')
ifeq ($(findstring darwin,$(UNAME)),darwin)
  PLATFORM := osx
else ifeq ($(findstring linux,$(UNAME)),linux)
  PLATFORM := linux
endif

.DEFAULT_GOAL := help

.PHONY: help list deploy update init gitconfig claude paseo

help: ## Show available targets
	@grep -hE '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | \
		awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-15s\033[0m %s\n", $$1, $$2}'

list: ## Show dotfiles in this repo
	@$(foreach val, $(DOTFILES), /bin/ls -dF $(val);)

deploy: claude ## Create symlinks to home directory
	@echo '==> Start to deploy dotfiles to home directory.'
	@echo ''
	@$(foreach val, $(DOTFILES), ln -sfnv $(abspath $(val)) $(HOME)/$(val);)

CLAUDE_CONFIGS := settings.json

claude: ## Link Claude Code config files to ~/.claude/ and ~/CLAUDE.md
	@mkdir -p $(HOME)/.claude
	@$(foreach val, $(CLAUDE_CONFIGS), ln -sfnv $(DOTPATH)/.claude/$(val) $(HOME)/.claude/$(val);)
	@ln -sfnv $(DOTPATH)/CLAUDE.md $(HOME)/CLAUDE.md

PASEO_PLUGINS  := $(sort $(patsubst %/paseo-plugin.json,%,$(wildcard $(DOTPATH)/paseo/plugins/*/paseo-plugin.json)))
# Pass PASEO_HOME as --home too, so every paseo command targets the same daemon
PASEO_HOME_OPT := $(if $(PASEO_HOME),--home "$(PASEO_HOME)")

paseo: ## Enable Paseo plugins and install the ones in paseo/plugins
	@if ! command -v paseo >/dev/null 2>&1; then \
		echo '==> paseo command not found. Install Paseo, then run this again.'; \
		exit 0; \
	fi; \
	if ! command -v jq >/dev/null 2>&1; then \
		echo '==> jq is required to read the output of paseo.' >&2; \
		exit 1; \
	fi; \
	echo '==> Paseo home: $(or $(PASEO_HOME),~/.paseo)'; \
	installed=$$(paseo plugin ls --json $(PASEO_HOME_OPT)) || { \
		echo '==> Could not list plugins. Is the Paseo daemon running?' >&2; \
		exit 1; \
	}; \
	if paseo daemon config get pluginsEnabled $(PASEO_HOME_OPT) | jq -e '.value == true' >/dev/null; then \
		echo '==> Plugins are already enabled'; \
	else \
		echo '==> Enabling plugins'; \
		paseo daemon config set pluginsEnabled true $(PASEO_HOME_OPT) >/dev/null || exit 1; \
	fi; \
	failed=0; \
	for dir in $(PASEO_PLUGINS); do \
		if printf '%s' "$$installed" | jq -e --arg dir "$$dir" 'any(.[]; .path == $$dir)' >/dev/null; then \
			echo "==> Skipping $$dir (already installed)"; \
		else \
			echo "==> Installing $$dir"; \
			paseo plugin install "$$dir" $(PASEO_HOME_OPT) >/dev/null || failed=1; \
		fi; \
	done; \
	paseo plugin ls $(PASEO_HOME_OPT); \
	exit $$failed

update: ## Fetch changes for this repo
	git pull origin main

gitconfig: ## Setup git user config
	@bash $(DOTPATH)/etc/init/common/01_set_gitconfig.sh

# Include platform-specific targets
-include $(DOTPATH)/etc/init/$(PLATFORM)/Makefile.mk
