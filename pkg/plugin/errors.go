package plugin

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/url"
	"syscall"
)

// unreachableMessage explains a request that never got an HTTP answer from the
// provider, in words a user can act on (the raw error goes to the log).
func unreachableMessage(providerURL string, err error) string {
	host := providerURL
	if u, perr := url.Parse(providerURL); perr == nil && u.Host != "" {
		host = u.Host
	}
	cause := "the connection failed"
	var dnsErr *net.DNSError
	var netErr net.Error
	switch {
	case errors.As(err, &dnsErr):
		cause = "the host name could not be resolved"
	case errors.Is(err, syscall.ECONNREFUSED):
		cause = "the connection was refused"
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		cause = "it did not answer in time"
	case errors.Is(err, syscall.ECONNRESET):
		cause = "the connection was reset"
	}
	return fmt.Sprintf("Couldn't reach the AI provider at %s: %s. An admin can check the provider URL with Test connection on the plugin's configuration page.", host, cause)
}

// statusMessage explains a provider's HTTP error status; the provider's own
// message is added after it by the frontend.
func statusMessage(code int) string {
	switch {
	case code == 401 || code == 403:
		return fmt.Sprintf("The AI provider rejected the API key (%d). An admin can check it on the plugin's configuration page", code)
	case code == 402:
		return "The AI provider account is out of credit (402)"
	case code == 404:
		return "The AI provider doesn't know this model or endpoint (404)"
	case code == 429:
		return "The AI provider is rate limiting requests (429). Try again in a moment"
	case code >= 500:
		return fmt.Sprintf("The AI provider had an error (%d). Try again in a moment", code)
	default:
		return fmt.Sprintf("The AI provider returned %d", code)
	}
}
