export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          plan: "free" | "payg";
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          plan?: "free" | "payg";
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          plan?: "free" | "payg";
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      projects: {
        Row: {
          id: string;
          user_id: string;
          name: string;
          subject: string;
          body: string;
          columns: string[];
          from_name: string;
          reply_to: string;
          min_gap_seconds: number;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          name: string;
          subject?: string;
          body?: string;
          columns?: string[];
          from_name?: string;
          reply_to?: string;
          min_gap_seconds?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          user_id?: string;
          name?: string;
          subject?: string;
          body?: string;
          columns?: string[];
          from_name?: string;
          reply_to?: string;
          min_gap_seconds?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      project_recipients: {
        Row: {
          id: string;
          project_id: string;
          email: string;
          fields: Json;
          status: "pending" | "sending" | "sent" | "failed";
          error: string | null;
          message_id: string | null;
          sent_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          project_id: string;
          email: string;
          fields?: Json;
          status?: "pending" | "sending" | "sent" | "failed";
          error?: string | null;
          message_id?: string | null;
          sent_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          project_id?: string;
          email?: string;
          fields?: Json;
          status?: "pending" | "sending" | "sent" | "failed";
          error?: string | null;
          message_id?: string | null;
          sent_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
};
