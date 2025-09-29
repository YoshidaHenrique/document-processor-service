/**
 * Global declarations to silence TypeScript errors for:
 * - Deno runtime globals used in Supabase Edge Functions
 * - URL imports (https://deno.land / https://esm.sh)
 * - pdfjs front-end import path
 *
 * This file intentionally uses broad any types to avoid compile-time issues;
 * it's fine to add precise types later if desired.
 */

/* Minimal Deno global (subset used in edge functions) */
declare const Deno: {
  env: {
    get(name: string): string | undefined;
  };
  [key: string]: any;
};

/* deno std serve */
declare module "https://deno.land/std@0.190.0/http/server.ts" {
  export function serve(handler: (req: Request) => Promise<Response> | Response): void;
}

/* supabase client from esm.sh (edge function usage) */
declare module "https://esm.sh/@supabase/supabase-js@*" {
  export function createClient(...args: any[]): any;
  export type SupabaseClient = any;
  export default any;
}

/* openai via esm.sh */
declare module "https://esm.sh/openai@4.29.1" {
  export class OpenAI {
    constructor(opts?: any);
    embeddings: {
      create(opts: any): Promise<any>;
    };
    // keep as any to allow other usages
    [key: string]: any;
  }
  export default OpenAI;
}

/* mammoth via esm.sh */
declare module "https://esm.sh/mammoth@1.8.0" {
  const mammoth: any;
  export default mammoth;
}

/* Fallback for other esm.sh imports (simple any) */
declare module "https://esm.sh/*" {
  const pkg: any;
  export default pkg;
}

/* pdfjs front-end import path used in DocumentManager */
declare module "pdfjs-dist/legacy/build/pdf" {
  export function getDocument(src: any): any;
  const _default: any;
  export default _default;
}

/* Allow plain pdfjs-dist root import as well (in case) */
declare module "pdfjs-dist" {
  const x: any;
  export default x;
}