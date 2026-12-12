package main

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

var upgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 4096,
	CheckOrigin: func(_ *http.Request) bool {
		// The bridge is normally bound to localhost and guarded by BRIDGE_TOKEN.
		// Allow all origins so native clients can connect from any runtime.
		return true
	},
}

// pendingActionTimeout bounds how long an adapter may take to answer an action.
const pendingActionTimeout = 30 * time.Second

type pendingAction struct {
	bot      *Client
	platform string
}

type Hub struct {
	mu       sync.RWMutex
	adapters map[string]*Client
	bots     map[*Client]struct{}
	pending  map[string]pendingAction
	token    string
	nextID   atomic.Uint64
}

func NewHub(token string) *Hub {
	return &Hub{
		adapters: make(map[string]*Client),
		bots:     make(map[*Client]struct{}),
		pending:  make(map[string]pendingAction),
		token:    token,
	}
}

func (h *Hub) ServeWS(w http.ResponseWriter, r *http.Request) {
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("upgrade %s: %v", r.RemoteAddr, err)
		return
	}

	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	_, raw, err := conn.ReadMessage()
	if err != nil {
		log.Printf("handshake read from %s: %v", r.RemoteAddr, err)
		_ = conn.Close()
		return
	}

	var hello Envelope
	if err := json.Unmarshal(raw, &hello); err != nil || hello.Op != opHello {
		writeAndClose(conn, Envelope{Op: opError, Error: "first message must be a hello envelope"})
		return
	}

	if hello.Role != roleAdapter && hello.Role != roleBot {
		writeAndClose(conn, Envelope{Op: opError, Error: "role must be adapter or bot"})
		return
	}
	if hello.Role == roleAdapter && hello.Platform != "discord" && hello.Platform != "fluxer" {
		writeAndClose(conn, Envelope{Op: opError, Error: "adapter platform must be discord or fluxer"})
		return
	}
	if h.token != "" && subtle.ConstantTimeCompare([]byte(hello.Token), []byte(h.token)) != 1 {
		writeAndClose(conn, Envelope{Op: opError, Error: "invalid bridge token"})
		return
	}

	client := newClient(h, conn, hello.Role, hello.Platform)
	_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
	if err := conn.WriteJSON(Envelope{
		Op:       opHello,
		Role:     client.role,
		Platform: client.platform,
	}); err != nil {
		_ = conn.Close()
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	log.Printf("%s connected from %s (%s)", client.role, client.remote, describePlatform(client))
	h.register(client)

	go client.writePump()
	go client.readPump()
}

func writeAndClose(conn *websocket.Conn, e Envelope) {
	_ = conn.SetWriteDeadline(time.Now().Add(writeWait))
	_ = conn.WriteJSON(e)
	_ = conn.Close()
}

func describePlatform(c *Client) string {
	if c.platform == "" {
		return "bot"
	}
	return c.platform
}

func (h *Hub) register(c *Client) {
	if c.role == roleBot {
		h.mu.Lock()
		h.bots[c] = struct{}{}
		type adapterSnapshot struct {
			platform string
			user     json.RawMessage
		}
		var adapters []adapterSnapshot
		for platform, adapter := range h.adapters {
			adapters = append(adapters, adapterSnapshot{platform: platform, user: adapter.user})
		}
		h.mu.Unlock()

		for _, adapter := range adapters {
			c.enqueue(makeEvent(adapter.platform, "adapterState", adapterStateData{
				Connected: true,
				User:      adapter.user,
			}))
		}
		return
	}

	h.mu.Lock()
	old := h.adapters[c.platform]
	h.adapters[c.platform] = c
	h.mu.Unlock()

	if old != nil && old != c {
		log.Printf("replacing existing %s adapter from %s", c.platform, old.remote)
		old.close()
	}

	h.broadcastToBots(makeEvent(c.platform, "adapterState", adapterStateData{Connected: true}))
}

func (h *Hub) unregister(c *Client) {
	if c.role == roleBot {
		h.mu.Lock()
		_, existed := h.bots[c]
		delete(h.bots, c)
		for id, pending := range h.pending {
			if pending.bot == c {
				delete(h.pending, id)
			}
		}
		h.mu.Unlock()
		if existed {
			log.Printf("bot disconnected from %s", c.remote)
		}
		return
	}

	h.mu.Lock()
	if h.adapters[c.platform] != c {
		h.mu.Unlock()
		return
	}
	delete(h.adapters, c.platform)

	var failed []struct {
		bot *Client
		id  string
	}
	for id, pending := range h.pending {
		if pending.platform == c.platform {
			delete(h.pending, id)
			failed = append(failed, struct {
				bot *Client
				id  string
			}{bot: pending.bot, id: id})
		}
	}
	h.mu.Unlock()

	for _, action := range failed {
		action.bot.enqueue(makeResult(action.id, false, nil, "adapter disconnected before the action completed"))
	}
	h.broadcastToBots(makeEvent(c.platform, "adapterState", adapterStateData{Connected: false}))
	log.Printf("%s adapter disconnected from %s", c.platform, c.remote)
}

func (h *Hub) handleMessage(c *Client, raw []byte) {
	var e Envelope
	if err := json.Unmarshal(raw, &e); err != nil {
		c.enqueue(Envelope{Op: opError, Error: "invalid JSON: " + err.Error()})
		return
	}

	switch e.Op {
	case opEvent:
		h.handleEvent(c, e)
	case opAction:
		h.handleAction(c, e)
	case opResult:
		h.handleResult(c, e)
	default:
		c.enqueue(Envelope{Op: opError, Error: "unknown op: " + e.Op})
	}
}

func (h *Hub) handleEvent(c *Client, e Envelope) {
	if c.role != roleAdapter {
		c.enqueue(Envelope{Op: opError, Error: "only adapters may send events"})
		return
	}
	if e.Event == "" {
		c.enqueue(Envelope{Op: opError, Error: "event name is required"})
		return
	}

	e.Op = opEvent
	e.Platform = c.platform
	e.Role = ""
	e.Token = ""
	if e.TS == 0 {
		e.TS = time.Now().UnixMilli()
	}

	if e.Event == "ready" {
		var payload struct {
			User json.RawMessage `json:"user"`
		}
		if err := json.Unmarshal(e.Data, &payload); err == nil {
			h.mu.Lock()
			if h.adapters[c.platform] == c {
				c.user = payload.User
			}
			h.mu.Unlock()
		}
	}

	h.broadcastToBots(e)
}

func (h *Hub) handleAction(c *Client, e Envelope) {
	if c.role != roleBot {
		c.enqueue(Envelope{Op: opError, Error: "only bots may send actions"})
		return
	}
	if e.Platform == "" {
		c.enqueue(makeResult(e.ID, false, nil, "action platform is required"))
		return
	}
	if e.Action == "" {
		c.enqueue(makeResult(e.ID, false, nil, "action name is required"))
		return
	}
	if e.ID == "" {
		e.ID = fmt.Sprintf("srv-%d-%d", time.Now().UnixNano(), h.nextID.Add(1))
	}
	if len(e.Data) == 0 {
		e.Data = json.RawMessage("{}")
	}

	h.mu.Lock()
	adapter := h.adapters[e.Platform]
	if adapter != nil {
		h.pending[e.ID] = pendingAction{bot: c, platform: e.Platform}
	}
	h.mu.Unlock()

	if adapter == nil {
		c.enqueue(makeResult(e.ID, false, nil, "no "+e.Platform+" adapter is connected"))
		return
	}

	e.Op = opAction
	e.Role = ""
	e.Token = ""
	e.TS = 0
	adapter.enqueue(e)

	time.AfterFunc(pendingActionTimeout, func() {
		h.expireAction(e.ID, c)
	})
}

func (h *Hub) expireAction(id string, bot *Client) {
	h.mu.Lock()
	pending, ok := h.pending[id]
	if ok && pending.bot == bot {
		delete(h.pending, id)
	} else {
		ok = false
	}
	h.mu.Unlock()

	if ok {
		bot.enqueue(makeResult(id, false, nil, "adapter did not respond in time"))
	}
}

func (h *Hub) handleResult(c *Client, e Envelope) {
	if c.role != roleAdapter {
		c.enqueue(Envelope{Op: opError, Error: "only adapters may send results"})
		return
	}
	if e.ID == "" {
		c.enqueue(Envelope{Op: opError, Error: "result id is required"})
		return
	}

	h.mu.Lock()
	pending, ok := h.pending[e.ID]
	if ok && pending.platform == c.platform {
		delete(h.pending, e.ID)
	} else {
		ok = false
	}
	h.mu.Unlock()

	if !ok {
		return
	}

	e.Op = opResult
	e.Role = ""
	e.Platform = ""
	e.Token = ""
	e.Event = ""
	e.Action = ""
	pending.bot.enqueue(e)
}

func (h *Hub) broadcastToBots(e Envelope) {
	h.mu.RLock()
	bots := make([]*Client, 0, len(h.bots))
	for bot := range h.bots {
		bots = append(bots, bot)
	}
	h.mu.RUnlock()

	for _, bot := range bots {
		bot.enqueue(e)
	}
}

func (h *Hub) ServeStatus(w http.ResponseWriter, _ *http.Request) {
	h.mu.RLock()
	adapters := make(map[string]adapterStatus, len(h.adapters))
	for platform, adapter := range h.adapters {
		adapters[platform] = adapterStatus{Connected: true, User: adapter.user}
	}
	payload := statusPayload{
		Adapters:       adapters,
		Bots:           len(h.bots),
		PendingActions: len(h.pending),
	}
	h.mu.RUnlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(payload)
}

type adapterStateData struct {
	Connected bool            `json:"connected"`
	User      json.RawMessage `json:"user,omitempty"`
}

type adapterStatus struct {
	Connected bool            `json:"connected"`
	User      json.RawMessage `json:"user,omitempty"`
}

type statusPayload struct {
	Adapters       map[string]adapterStatus `json:"adapters"`
	Bots           int                      `json:"bots"`
	PendingActions int                      `json:"pendingActions"`
}

func makeEvent(platform, event string, data any) Envelope {
	raw, _ := json.Marshal(data)
	return Envelope{
		Op:       opEvent,
		Platform: platform,
		Event:    event,
		Data:     raw,
		TS:       time.Now().UnixMilli(),
	}
}

func makeResult(id string, ok bool, data any, errMessage string) Envelope {
	result := Envelope{
		Op: opResult,
		ID: id,
		OK: &ok,
	}
	if data != nil {
		raw, _ := json.Marshal(data)
		result.Data = raw
	}
	if errMessage != "" {
		result.Error = errMessage
	}
	return result
}
