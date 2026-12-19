package plugin

import (
	"context"
	"errors"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestUnreachableMessage(t *testing.T) {
	// A closed port: connection refused.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close()
	_, err = http.Get("http://" + addr + "/v1/chat/completions")
	got := unreachableMessage("http://"+addr+"/v1", err)
	if !strings.Contains(got, "at "+addr+": the connection was refused") {
		t.Errorf("refused: %q", got)
	}

	client := http.Client{Timeout: time.Millisecond}
	_, err = client.Get("http://10.255.255.1/")
	if got := unreachableMessage("https://example.com/api/v1", err); !strings.Contains(got, "at example.com: it did not answer in time") {
		t.Errorf("timeout: %q", got)
	}

	dns := &net.DNSError{Err: "no such host", Name: "nope.invalid", IsNotFound: true}
	if got := unreachableMessage("https://nope.invalid/v1", dns); !strings.Contains(got, "could not be resolved") {
		t.Errorf("dns: %q", got)
	}
	if got := unreachableMessage("x", errors.New("odd")); !strings.Contains(got, "the connection failed") {
		t.Errorf("other: %q", got)
	}
	if got := unreachableMessage("x", context.DeadlineExceeded); !strings.Contains(got, "did not answer in time") {
		t.Errorf("deadline: %q", got)
	}
}

func TestStatusMessage(t *testing.T) {
	for code, want := range map[int]string{
		401: "rejected the API key (401)",
		402: "out of credit (402)",
		429: "rate limiting",
		503: "had an error (503)",
		418: "returned 418",
	} {
		if got := statusMessage(code); !strings.Contains(got, want) {
			t.Errorf("%d: %q", code, got)
		}
	}
}
