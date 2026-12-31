package mcphost

import "github.com/agenticx/enterprise/gateway/internal/approval"

// TicketStore is the approval ticket backend used by invokeTool.
type TicketStore interface {
	Open(approval.Ticket) approval.Ticket
	Consume(string, approval.Binding) (approval.Ticket, error)
}

func (h *Host) SetApprovalStore(store TicketStore) {
	if h == nil {
		return
	}
	h.tickets = store
}
