package app

// Minimal Docker Engine API client over the unix socket (no SDK dependency).

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"
)

const dockerSock = "/var/run/docker.sock"

func dockerClient(t time.Duration) *http.Client {
	return &http.Client{
		Timeout: t,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "unix", dockerSock)
			},
		},
	}
}

func (a *App) DockerGet(path string, t time.Duration) ([]byte, error) {
	return a.DockerDo("GET", path, nil, t)
}

func (a *App) DockerPost(path string, t time.Duration) ([]byte, error) {
	return a.DockerDo("POST", path, nil, t)
}

// DockerDo performs a raw docker API call over the unix socket.
func (a *App) DockerDo(method, path string, body []byte, t time.Duration) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), t)
	defer cancel()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://docker"+path, rd)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := dockerClient(t).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode >= 400 {
		return b, fmt.Errorf("docker api %d: %s", resp.StatusCode, string(b))
	}
	return b, err
}

type DockerContainer struct {
	ID      string   `json:"id"`
	Name    string   `json:"name"`
	Image   string   `json:"image"`
	State   string   `json:"state"`
	Status  string   `json:"status"`
	Ports   []string `json:"ports"`
	Started string   `json:"started,omitempty"`
}

func (a *App) DockerContainers() ([]DockerContainer, error) {
	body, err := a.DockerGet("/containers/json?all=true", 5*time.Second)
	if err != nil {
		return nil, err
	}
	var raw []struct {
		ID      string   `json:"Id"`
		Names   []string `json:"Names"`
		Image   string   `json:"Image"`
		State   string   `json:"State"`
		Status  string   `json:"Status"`
		Created string   `json:"Created"`
		Ports   []struct {
			IP          string `json:"IP"`
			PrivatePort uint16 `json:"PrivatePort"`
			PublicPort  uint16 `json:"PublicPort"`
			Type        string `json:"Type"`
		} `json:"Ports"`
	}
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil, err
	}
	out := make([]DockerContainer, 0, len(raw))
	for _, c := range raw {
		name := c.ID[:12]
		if len(c.Names) > 0 {
			name = trimSlash(c.Names[0])
		}
		var ports []string
		seen := map[string]bool{}
		for _, p := range c.Ports {
			if p.PublicPort == 0 {
				continue
			}
			s := fmt.Sprintf("%d->%d/%s", p.PublicPort, p.PrivatePort, p.Type)
			if !seen[s] {
				seen[s] = true
				ports = append(ports, s)
			}
		}
		out = append(out, DockerContainer{
			ID: c.ID, Name: name, Image: c.Image, State: c.State, Status: c.Status, Ports: ports,
		})
	}
	return out, nil
}

func trimSlash(s string) string {
	for len(s) > 0 && s[0] == '/' {
		s = s[1:]
	}
	return s
}
