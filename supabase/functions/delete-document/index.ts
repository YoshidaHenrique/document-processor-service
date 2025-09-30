/// <reference types="https://esm.sh/v135/@supabase/functions-js@2.4.1/src/edge-runtime.d.ts" />
import { serve } from "https://deno.land/std@0.190.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !supabaseServiceKey) {
      throw new Error('Missing Supabase environment variables.');
    }

    const { documentName } = await req.json();
    if (!documentName) {
      return new Response(JSON.stringify({ error: 'Missing documentName in request body' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Use the service role key to have admin privileges for deletion
    const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey);

    // Get user from the authorization header to ensure security
    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
        throw new Error('Authorization header is missing.');
    }
    const userResponse = await createClient(supabaseUrl, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: authHeader } }
    }).auth.getUser();

    const user = userResponse.data.user;
    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 1. Delete chunks from the database table
    const { error: dbError } = await supabaseAdmin
      .from('document_chunks')
      .delete()
      .eq('document_name', documentName)
      .eq('user_id', user.id); // Security: Only delete chunks owned by the user

    if (dbError) {
      throw new Error(`Database deletion failed: ${dbError.message}`);
    }

    // 2. Delete the file from storage
    const filePath = `${user.id}/${documentName}`;
    const { error: storageError } = await supabaseAdmin.storage
      .from('documents')
      .remove([filePath]);

    if (storageError) {
      // Note: In a real-world scenario, you might want to handle cases where DB deletion succeeds but storage fails.
      // For now, we'll just report the error.
      throw new Error(`Storage deletion failed: ${storageError.message}`);
    }

    return new Response(JSON.stringify({ message: 'Document and its chunks deleted successfully.' }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    });

  } catch (error) {
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 500,
    });
  }
});