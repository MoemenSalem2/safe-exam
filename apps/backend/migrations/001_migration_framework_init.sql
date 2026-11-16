-- Migration 001: Migration Framework Initialization
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.0 Foundation & Scaffolding
-- Description: Establishes base PostgreSQL extensions required for cryptographic UUID generation.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

COMMENT ON EXTENSION "pgcrypto" IS 'Cryptographic functions for Secure Smart Examination Platform';
COMMENT ON SCHEMA "public" IS 'Secure Smart Examination Platform - Foundation Schema';
