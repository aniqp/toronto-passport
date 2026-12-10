import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
);

export type Stamp = {
  user_id: string;
  neighbourhood_id: number;
  tip: string | null;
  created_at: string;
};
