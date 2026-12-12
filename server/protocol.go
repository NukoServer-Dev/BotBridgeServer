package main

import "encoding/json"

// Envelope is the single JSON shape exchanged over the bridge WebSocket.
// Only the fields relevant to each op are populated.
type Envelope struct {
	Op       string          `json:"op"`
	Role     string          `json:"role,omitempty"`
	Platform string          `json:"platform,omitempty"`
	Token    string          `json:"token,omitempty"`
	Event    string          `json:"event,omitempty"`
	Action   string          `json:"action,omitempty"`
	ID       string          `json:"id,omitempty"`
	Data     json.RawMessage `json:"data,omitempty"`
	OK       *bool           `json:"ok,omitempty"`
	Error    string          `json:"error,omitempty"`
	TS       int64           `json:"ts,omitempty"`
}

const (
	opHello  = "hello"
	opEvent  = "event"
	opAction = "action"
	opResult = "result"
	opError  = "error"

	roleAdapter = "adapter"
	roleBot     = "bot"
)
