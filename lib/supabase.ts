import { createClient } from "@supabase/supabase-js";

export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.co",
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "placeholder",
);

export type Stamp = {
  user_id: string;
  neighbourhood_id: number;
  tip: string | null;
  created_at: string;
};
