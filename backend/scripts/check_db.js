import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.VITE_SUPABASE_URL || "https://smkwoszizgbvflrczsge.supabase.co";
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY || "sb_publishable_XEtgz6amLy8je54dW4qA2w_1my9paxX";

const supabase = createClient(supabaseUrl, supabaseAnonKey);

async function checkDatabase() {
  console.log('Testing Supabase connectivity...');
  
  const { data, error } = await supabase.from('indicators').select('*').limit(1);
  if (error) {
    console.log('Indicators table query error:', error.message);
  } else {
    console.log('Successfully connected to Supabase! Indicators sample count:', data?.length);
  }

  const { data: threadsData, error: threadsError } = await supabase.from('agent_threads').select('*').limit(1);
  if (threadsError) {
    console.log('agent_threads table status:', threadsError.message);
    console.log('NOTE: DDL tables (such as agent_threads, agent_runs, metric_catalog, evaluator_scores) can be executed directly in your Supabase SQL Editor using the migration file at /backend/migrations/001_initial_sovereign_schema.sql.');
  } else {
    console.log('agent_threads table exists!', threadsData);
  }
}

checkDatabase();
