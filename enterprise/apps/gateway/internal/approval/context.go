package approval

import "context"

type ctxKey int

const (
	ticketKey ctxKey = iota + 1
	idemKey
)

func WithTicketID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, ticketKey, id)
}

func TicketIDFrom(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	v, _ := ctx.Value(ticketKey).(string)
	return v
}

func WithIdempotencyKey(ctx context.Context, key string) context.Context {
	return context.WithValue(ctx, idemKey, key)
}

func IdempotencyKeyFrom(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	v, _ := ctx.Value(idemKey).(string)
	return v
}
