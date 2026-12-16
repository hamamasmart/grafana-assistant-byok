package plugin

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
)

// Model is a model the admin allows users to pick.
type Model struct {
	// ID is the provider's model ID, e.g. "deepseek/deepseek-v4.1-flash-1214".
	ID string `json:"id"`
	// Label is shown in the model picker.
	Label string `json:"label"`
	// Reasoning reports whether the model accepts a reasoning effort.
	Reasoning bool `json:"reasoning"`
	// Vision reports whether the model accepts images (enables the screenshot tool).
	Vision bool `json:"vision"`
	// ContextLength is the model's context window in tokens; 0 = ask the provider.
	ContextLength int `json:"contextLength,omitempty"`
	// DefaultContext is the context size users start with; 0 = min(window, 128k).
	DefaultContext int `json:"defaultContext,omitempty"`
}

// Rule is one organization rule. Disabled rules are kept but not used.
type Rule struct {
	ID      string `json:"id"`
	Text    string `json:"text"`
	Enabled bool   `json:"enabled"`
}

// Rules accepts the current list format and the earlier single text block
// (one rule per line).
type Rules []Rule

func (r *Rules) UnmarshalJSON(b []byte) error {
	var text string
	if err := json.Unmarshal(b, &text); err == nil {
		out := Rules{}
		for i, line := range strings.Split(text, "\n") {
			if line = strings.TrimSpace(line); line != "" {
				out = append(out, Rule{ID: fmt.Sprintf("legacy-%d", i), Text: line, Enabled: true})
			}
		}
		*r = out
		return nil
	}
	var raw []struct {
		ID      string `json:"id"`
		Text    string `json:"text"`
		Enabled *bool  `json:"enabled"`
	}
	if err := json.Unmarshal(b, &raw); err != nil {
		return err
	}
	out := make(Rules, 0, len(raw))
	for i, x := range raw {
		id := x.ID
		if id == "" {
			id = fmt.Sprintf("rule-%d", i)
		}
		out = append(out, Rule{ID: id, Text: x.Text, Enabled: x.Enabled == nil || *x.Enabled})
	}
	*r = out
	return nil
}

// Prompt returns the enabled rules as a Markdown list ("" if none).
func (r Rules) Prompt() string {
	var lines []string
	for _, x := range r {
		if t := strings.Join(strings.Fields(x.Text), " "); x.Enabled && t != "" {
			lines = append(lines, "- "+t)
		}
	}
	return strings.Join(lines, "\n")
}

// Settings is the plugin's org-level configuration (jsonData + secureJsonData).
type Settings struct {
	// ProviderURL is the OpenAI-compatible base URL (OpenRouter by default).
	ProviderURL string `json:"providerUrl"`
	// Models are the models users may pick; the first is the default.
	Models []Model `json:"models"`
	// DefaultModel is the default model ID (must be one of Models).
	DefaultModel string `json:"defaultModel"`
	// DefaultEffort is the default reasoning effort.
	DefaultEffort string `json:"defaultEffort"`
	// OrgRules are instructions from the admin for every conversation.
	OrgRules Rules `json:"orgRules"`

	apiKey string
}

const defaultProviderURL = "https://openrouter.ai/api/v1"

// Efforts are the reasoning efforts users can pick ("none" turns reasoning off).
var Efforts = []string{"none", "low", "medium", "high"}

func loadSettings(s backend.AppInstanceSettings) (Settings, error) {
	var out Settings
	if len(s.JSONData) > 0 {
		if err := json.Unmarshal(s.JSONData, &out); err != nil {
			return out, fmt.Errorf("parse settings: %w", err)
		}
	}
	out.apiKey = s.DecryptedSecureJSONData["apiKey"]
	if out.OrgRules == nil {
		out.OrgRules = Rules{}
	}
	if out.ProviderURL == "" {
		out.ProviderURL = defaultProviderURL
	}
	out.ProviderURL = strings.TrimSuffix(out.ProviderURL, "/")
	if len(out.Models) == 0 {
		out.Models = []Model{{ID: "deepseek/deepseek-v4.1-flash-1214", Label: "DeepSeek V4.1 Flash", Reasoning: true}}
	}
	if out.model(out.DefaultModel) == nil {
		out.DefaultModel = out.Models[0].ID
	}
	if !validEffort(out.DefaultEffort) {
		out.DefaultEffort = "low"
	}
	return out, nil
}

// model returns the allowed model with this ID, or nil.
func (s Settings) model(id string) *Model {
	for i := range s.Models {
		if s.Models[i].ID == id {
			return &s.Models[i]
		}
	}
	return nil
}

func validEffort(e string) bool {
	for _, x := range Efforts {
		if x == e {
			return true
		}
	}
	return false
}
