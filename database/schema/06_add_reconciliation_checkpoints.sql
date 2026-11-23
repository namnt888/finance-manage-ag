ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS recon_status TEXT DEFAULT 'unreconciled';
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS reconciled_by TEXT;
ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS recon_checkpoint_id UUID;

UPDATE public.transactions
SET recon_status = 'unreconciled'
WHERE recon_status IS NULL;

CREATE TABLE IF NOT EXISTS public.reconciliation_checkpoints (
  id UUID PRIMARY KEY,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  cluster_key TEXT,
  checkpoint_at TIMESTAMPTZ NOT NULL,
  anchor_txn_id UUID REFERENCES public.transactions(id) ON DELETE SET NULL,
  verified_available_balance NUMERIC,
  verified_utilized_debt NUMERIC,
  verified_own_balance NUMERIC,
  reconciled_by TEXT NOT NULL,
  is_locked BOOLEAN DEFAULT true,
  notes TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_account_at
  ON public.reconciliation_checkpoints(account_id, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_reconciliation_checkpoints_cluster_at
  ON public.reconciliation_checkpoints(cluster_key, checkpoint_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_recon_status
  ON public.transactions(recon_status, occurred_at);
