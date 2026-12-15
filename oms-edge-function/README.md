# OMS order-lookup Edge Function

Runs in the **OMS** Supabase project (not the VMS one). The VMS backend calls it to get an order's items by AWB or Order ID.
It returns only: order_id, awb, channel, warehouse, status, items (sku, name, qty, price). No customer data.

## 1. Fill in the settings
Open `order-lookup/index.ts` and edit the `MAP` block at the top: your real table and column names.
If the AWB is on a separate shipments table, tell Claude and the lookup will be adjusted.

## 2. Make a secret key (only you see it)
In PowerShell:

    -join ((48..57) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })

Keep the result private (Notepad). Do not paste it in chat.

## 3. Deploy (Supabase CLI, logged in to the OMS project)

    supabase secrets set VMS_KEY=<the key from step 2>
    supabase functions deploy order-lookup --no-verify-jwt

`--no-verify-jwt` is needed because the VMS authenticates with the `x-vms-key` header, not a Supabase login.

## 4. Try it (replace the key and an AWB; works from PowerShell)

    curl.exe -H "x-vms-key: <the key>" "https://<oms-project-ref>.supabase.co/functions/v1/order-lookup?code=<an AWB>"

You should see JSON with `items`. A wrong key gives 401, an unknown code gives 404.

## 5. Tell Claude it works
The VMS side (calling this function from the Pack screen and Orders tab) is added on the `developing` branch next. The key and the
function address go into the VMS server's settings, set by you; they are never put in code or chat.
