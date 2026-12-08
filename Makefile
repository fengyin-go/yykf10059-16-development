.PHONY: install frontend build test-transfer

install:
	cd frontend && npm ci

frontend:
	cd frontend && npm run dev

build:
	cd frontend && npm run build

# 换机接收领域测试：用 esbuild 打包到临时目录后交给 node:test，不污染源码树
test-transfer:
	cd frontend && mkdir -p /tmp/transfer-tests && \
	./node_modules/.bin/esbuild src/domain/transfer/logic.test.ts --bundle --platform=node --format=esm --alias:@=./src --outfile=/tmp/transfer-tests/logic.test.mjs && \
	./node_modules/.bin/esbuild src/domain/transfer/service.test.ts --bundle --platform=node --format=esm --alias:@=./src --outfile=/tmp/transfer-tests/service.test.mjs && \
	node --test /tmp/transfer-tests/logic.test.mjs /tmp/transfer-tests/service.test.mjs
