package plugin

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"time"
)

// Context sizes when neither the admin nor the provider says otherwise.
const (
	fallbackContextLength  = 65536
	defaultContextCap      = 131072
	providerModelsCacheTTL = 6 * time.Hour
)

// providerModels caches the provider's model list (OpenAI-compatible
// GET /models; OpenRouter includes context_length) to fill in context sizes
// the admin didn't set.
type providerModels struct {
	mu      sync.Mutex
	fetched time.Time
	lengths map[string]int
}

func (p *providerModels) contextLengths(ctx context.Context, client *http.Client, baseURL, apiKey string) map[string]int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.lengths != nil && time.Since(p.fetched) < providerModelsCacheTTL {
		return p.lengths
	}
	lengths := map[string]int{}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/models", nil)
	if err == nil {
		if apiKey != "" {
			req.Header.Set("Authorization", "Bearer "+apiKey)
		}
		if res, err := client.Do(req); err == nil {
			defer res.Body.Close()
			var body struct {
				Data []struct {
					ID            string `json:"id"`
					ContextLength int    `json:"context_length"`
					TopProvider   struct {
						ContextLength int `json:"context_length"`
					} `json:"top_provider"`
				} `json:"data"`
			}
			if res.StatusCode == http.StatusOK && json.NewDecoder(res.Body).Decode(&body) == nil {
				for _, m := range body.Data {
					n := m.ContextLength
					if n == 0 {
						n = m.TopProvider.ContextLength
					}
					if n > 0 {
						lengths[m.ID] = n
					}
				}
			}
		}
	}
	// Cache failures too (briefly retried after the TTL), so config stays fast.
	p.lengths, p.fetched = lengths, time.Now()
	return lengths
}

// modelInfo is a model as the UI gets it: admin settings with context sizes resolved.
type modelInfo struct {
	Model
	ContextLength  int `json:"contextLength"`
	DefaultContext int `json:"defaultContext"`
}

func resolveModels(models []Model, detected map[string]int) []modelInfo {
	out := make([]modelInfo, 0, len(models))
	for _, m := range models {
		length := m.ContextLength
		if length <= 0 {
			length = detected[m.ID]
		}
		if length <= 0 {
			length = fallbackContextLength
		}
		def := m.DefaultContext
		if def <= 0 {
			def = min(length, defaultContextCap)
		}
		out = append(out, modelInfo{Model: m, ContextLength: length, DefaultContext: min(def, length)})
	}
	return out
}
