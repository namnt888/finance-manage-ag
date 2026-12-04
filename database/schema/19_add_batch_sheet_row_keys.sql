ALTER TABLE public.batch_export_sheet_profiles
  ADD COLUMN IF NOT EXISTS columns_json JSONB;

UPDATE public.batch_export_sheet_profiles
SET columns_json = '[{"col":"A","field":"spacer","header":""},{"col":"B","field":"index","header":"STT"},{"col":"C","field":"bank_number","header":"Số tài khoản"},{"col":"D","field":"receiver_name","header":"Tên người thụ hưởng"},{"col":"E","field":"mapped_bank_name","header":"Ngân hàng thụ hưởng/Chi nhánh"},{"col":"F","field":"amount","header":"Số tiền"},{"col":"G","field":"note","header":"Nội dung chuyển khoản"}]'::jsonb,
    updated_at = now()
WHERE bank_type = 'MBB';

UPDATE public.batch_export_sheet_profiles
SET columns_json = '[{"col":"A","field":"index","header":"STT"},{"col":"B","field":"receiver_name","header":"Tên người nhận"},{"col":"C","field":"bank_number","header":"Số tài khoản nhận"},{"col":"D","field":"amount","header":"Số tiền chuyển"},{"col":"E","field":"note","header":"Nội dung giao dịch"},{"col":"F","field":"mapped_bank_name","header":"Tên ngân hàng nhận"}]'::jsonb,
    updated_at = now()
WHERE bank_type = 'VIB';
