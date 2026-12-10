# Ubunraid daemon build
# `make` → dist/ubunraid with the webui embedded from ../webui
GO      ?= go
BIN     := dist/ubunraid
WEBDIST := internal/webui/dist

.PHONY: all build webui test vet e2e clean install-webui-placeholder

all: webui build

build:
	$(GO) build -trimpath -ldflags "-s -w" -o $(BIN) ./cmd/ubunraid

webui:
	@mkdir -p $(WEBDIST)
	@if [ -f ../webui/index.html ]; then \
	  rsync -a --delete ../webui/ $(WEBDIST)/ ; \
	  rm -f $(WEBDIST)/README.md $(WEBDIST)/fixtures/*.json 2>/dev/null || true ; \
	  echo "webui: embedded ../webui ($(shell find $(WEBDIST) -type f | wc -l) files, $(du -sh $(WEBDIST) | cut -f1))" ; \
	else \
	  echo "webui: ../webui missing, keeping placeholder" ; \
	fi

test:
	$(GO) test ./...

vet:
	$(GO) vet ./...

e2e: build
	sudo -E bash ../scripts/e2e-loopback.sh $(CURDIR)/$(BIN)

clean:
	rm -rf dist
