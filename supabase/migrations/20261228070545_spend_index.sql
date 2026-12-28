-- What was spent is read from the few replies that cost something, not from every reply ever imported.
create index messages_spent_idx on public.messages (created_at) where role = 'assistant' and cost_usd > 0;
