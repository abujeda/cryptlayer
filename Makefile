.DEFAULT_GOAL := help
COMPOSE ?= docker compose
PORT ?= 8080
export PORT

.PHONY: help config build compile up start ready down stop restart logs ps test test-browser

help:
	@echo 'CryptLayer | http://127.0.0.1:$(PORT)/'
	@echo 'make config         Create local settings if missing'
	@echo 'make build          Validate the app and build the server image'
	@echo 'make up             Build and start in the background (PORT=8080)'
	@echo 'make down           Stop and remove the server container'
	@echo 'make restart        Rebuild and restart the server'
	@echo 'make ready          Check the running server'
	@echo 'make logs | ps      Follow logs or show container status'
	@echo 'make test           Run unit tests in Docker'
	@echo 'make test-browser   Run local Playwright tests'

config:
	@test -f public/config.json || cp -n config.json.sample public/config.json

build: config
	$(COMPOSE) build web

compile: build

up: build
	$(COMPOSE) up -d --wait web
	@echo 'CryptLayer is running at http://127.0.0.1:$(PORT)/'

start: up

ready:
	$(COMPOSE) exec -T web wget -q -O /dev/null http://127.0.0.1/

down:
	$(COMPOSE) down

stop: down

restart: down
	$(MAKE) up

logs:
	$(COMPOSE) logs -f web

ps:
	$(COMPOSE) ps

test:
	docker build --target test -t cryptlayer:test .
	docker run --rm cryptlayer:test

test-browser:
	npm run browser
