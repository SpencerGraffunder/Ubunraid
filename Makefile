# Ubunraid build orchestration (source tree root)
#
#   make webui    stage the SPA into the daemon's embed dir
#   make daemon   build the daemon binary with the SPA embedded
#   make deb      build the installable package (implies make daemon)
#   make clean    remove build outputs

VERSION  ?= 0.1.0
WEBUI_SRC  := webui
WEBUI_DIST := daemon/internal/webui/dist
DIST       := dist

.PHONY: webui daemon deb clean
.SILENT: webui daemon deb clean

webui:
	rm -rf $(WEBUI_DIST)
	mkdir -p $(WEBUI_DIST)
	rsync -a --exclude dev/ --exclude fixtures/ --exclude .preview/ \
	      --exclude README.md --exclude js/mock.js \
	      $(WEBUI_SRC)/ $(WEBUI_DIST)/

daemon: webui
	cd daemon && go build -trimpath \
	  -ldflags "-s -w -X main.version=$(VERSION)" \
	  -o dist/ubunraid ./cmd/ubunraid

deb: daemon
	bash packaging/build-deb.sh --version $(VERSION) -o $(DIST)

clean:
	rm -rf daemon/dist $(DIST)
