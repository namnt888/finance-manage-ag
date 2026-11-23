CREATE TABLE IF NOT EXISTS public.account_relationships (
  id TEXT PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  related_account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  relation_type TEXT NOT NULL,
  label TEXT,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(account_id, related_account_id, relation_type)
);

CREATE INDEX IF NOT EXISTS idx_account_relationships_account
  ON public.account_relationships(account_id, relation_type);
CREATE INDEX IF NOT EXISTS idx_account_relationships_related
  ON public.account_relationships(related_account_id, relation_type);

INSERT INTO public.account_relationships (
  id, account_id, related_account_id, relation_type, label
)
SELECT
  'payment-bank:' || c.id::text || ':' || b.id::text,
  c.id,
  b.id,
  'payment_bank',
  'Payment bank'
FROM public.accounts c
JOIN public.accounts b
  ON b.type IN ('bank', 'savings')
 AND NULLIF(BTRIM(b.account_number), '') IS NOT NULL
 AND b.account_number = c.account_number
WHERE c.type = 'credit_card'
  AND c.is_active = true
  AND b.is_active = true
  AND (
    SELECT COUNT(*)
    FROM public.accounts candidate
    WHERE candidate.type IN ('bank', 'savings')
      AND candidate.is_active = true
      AND candidate.account_number = c.account_number
  ) = 1
ON CONFLICT (account_id, related_account_id, relation_type) DO NOTHING;
