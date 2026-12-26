.PHONY: start test lint type-check setup help

start:
	@echo "Starting development servers..."
	npm run dev

test:
	@echo "Running test suites..."
	@echo "  Server tests..."
	cd server && bun test
	@echo "  Web tests..."
	cd web-next && npm test
	@echo "  Engine tests..."
	.venv/bin/python -m pytest tests -q

lint:
	@echo "Running linters..."
	@echo "  Server lint..."
	cd server && bun run lint
	@echo "  Web lint..."
	cd web-next && npm run lint
	@echo "  Engine lint..."
	.venv/bin/python -m flake8 engine/core/

type-check:
	@echo "Running type check..."
	@echo "  Server type-check..."
	cd server && bun run type-check
	@echo "  Web type-check..."
	cd web-next && npm run typecheck
	@echo "  Engine type-check..."
	python -m py_compile engine/core/*.py

setup:
	@echo "Setting up CoachAI..."
	@echo "  Root dev dependencies..."
	npm install
	@echo "  Server dependencies..."
	cd server && bun install
	@echo "  Web dependencies..."
	cd web-next && npm install
	@echo "  Environment setup..."
	cp .env.example .env
	@echo "  Engine dependencies..."
	cd engine && python -m pip install -r requirements.txt
	@echo "  Database & Redis..."
	docker compose up -d db redis

help:
	@echo "Available Make targets:"
	@echo "  start    - Start development servers"
	@echo "  test     - Run all test suites"
	@echo "  lint     - Run linters"
	@echo "  type-check - Run type checking"
	@echo "  setup    - Full setup (deps + env + infra)"
