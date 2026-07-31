-- QuickChat Database Optimization for 1M Users
-- This migration adds indexes, partitioning, and optimizations

-- ============================================
-- 1. Add Indexes for Performance
-- ============================================

-- Users table indexes
CREATE INDEX CONCURRENTLY idx_users_phone ON public.users(phone);
CREATE INDEX CONCURRENTLY idx_users_status ON public.users(status);
CREATE INDEX CONCURRENTLY idx_users_created_at ON public.users(created_at DESC);
CREATE INDEX CONCURRENTLY idx_users_last_seen ON public.users(last_seen DESC);

-- Messages table indexes
CREATE INDEX CONCURRENTLY idx_messages_conversation_id ON public.messages(conversation_id);
CREATE INDEX CONCURRENTLY idx_messages_sender_id ON public.messages(sender_id);
CREATE INDEX CONCURRENTLY idx_messages_created_at ON public.messages(created_at DESC);
CREATE INDEX CONCURRENTLY idx_messages_read_status ON public.messages(read_status);
CREATE INDEX CONCURRENTLY idx_messages_conversation_created ON public.messages(conversation_id, created_at DESC);
CREATE INDEX CONCURRENTLY idx_messages_sender_created ON public.messages(sender_id, created_at DESC);

-- Conversations table indexes
CREATE INDEX CONCURRENTLY idx_conversations_user1_id ON public.conversations(user1_id);
CREATE INDEX CONCURRENTLY idx_conversations_user2_id ON public.conversations(user2_id);
CREATE INDEX CONCURRENTLY idx_conversations_updated_at ON public.conversations(updated_at DESC);
CREATE INDEX CONCURRENTLY idx_conversations_user1_user2 ON public.conversations(user1_id, user2_id);

-- Contacts table indexes
CREATE INDEX CONCURRENTLY idx_contacts_user_id ON public.contacts(user_id);
CREATE INDEX CONCURRENTLY idx_contacts_contact_user_id ON public.contacts(contact_user_id);
CREATE INDEX CONCURRENTLY idx_contacts_user_contact ON public.contacts(user_id, contact_user_id);

-- OTP Verification table indexes
CREATE INDEX CONCURRENTLY idx_otp_phone ON public.otp_verifications(phone);
CREATE INDEX CONCURRENTLY idx_otp_created_at ON public.otp_verifications(created_at DESC);

-- ============================================
-- 2. Add Partitioning for Messages Table
-- ============================================

-- Create partitioned messages table by date
CREATE TABLE IF NOT EXISTS public.messages_partitioned (
    id SERIAL,
    conversation_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL,
    read_status VARCHAR(50) NOT NULL,
    PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

-- Create monthly partitions
CREATE TABLE messages_2024_01 PARTITION OF public.messages_partitioned
    FOR VALUES FROM ('2024-01-01') TO ('2024-02-01');

CREATE TABLE messages_2024_02 PARTITION OF public.messages_partitioned
    FOR VALUES FROM ('2024-02-01') TO ('2024-03-01');

-- Add more partitions as needed

-- ============================================
-- 3. Add Materialized Views for Analytics
-- ============================================

-- User activity summary
CREATE MATERIALIZED VIEW IF NOT EXISTS user_activity_summary AS
SELECT 
    u.id,
    u.phone,
    u.name,
    COUNT(DISTINCT c.id) as conversation_count,
    COUNT(DISTINCT m.id) as message_count,
    MAX(m.created_at) as last_message_time,
    u.last_seen,
    u.created_at
FROM public.users u
LEFT JOIN public.conversations c ON (u.id = c.user1_id OR u.id = c.user2_id)
LEFT JOIN public.messages m ON (u.id = m.sender_id)
GROUP BY u.id, u.phone, u.name, u.last_seen, u.created_at;

CREATE INDEX idx_user_activity_summary_id ON user_activity_summary(id);

-- Conversation statistics
CREATE MATERIALIZED VIEW IF NOT EXISTS conversation_statistics AS
SELECT 
    c.id,
    c.user1_id,
    c.user2_id,
    COUNT(m.id) as total_messages,
    COUNT(CASE WHEN m.read_status = 'Read' THEN 1 END) as read_messages,
    COUNT(CASE WHEN m.read_status = 'Delivered' THEN 1 END) as delivered_messages,
    MAX(m.created_at) as last_message_time,
    c.created_at
FROM public.conversations c
LEFT JOIN public.messages m ON c.id = m.conversation_id
GROUP BY c.id, c.user1_id, c.user2_id, c.created_at;

CREATE INDEX idx_conversation_stats_id ON conversation_statistics(id);

-- ============================================
-- 4. Add Connection Pooling Configuration
-- ============================================

-- Increase max connections
ALTER SYSTEM SET max_connections = 5000;
ALTER SYSTEM SET shared_buffers = '16GB';
ALTER SYSTEM SET effective_cache_size = '48GB';
ALTER SYSTEM SET maintenance_work_mem = '2GB';
ALTER SYSTEM SET checkpoint_completion_target = 0.9;
ALTER SYSTEM SET wal_buffers = '16MB';
ALTER SYSTEM SET default_statistics_target = 100;
ALTER SYSTEM SET random_page_cost = 1.1;
ALTER SYSTEM SET effective_io_concurrency = 200;
ALTER SYSTEM SET work_mem = '4MB';

-- ============================================
-- 5. Add Query Optimization
-- ============================================

-- Enable query parallelization
ALTER SYSTEM SET max_parallel_workers_per_gather = 4;
ALTER SYSTEM SET max_parallel_workers = 8;
ALTER SYSTEM SET max_parallel_maintenance_workers = 4;

-- ============================================
-- 6. Add Replication Settings
-- ============================================

-- Enable WAL archiving for replication
ALTER SYSTEM SET wal_level = 'replica';
ALTER SYSTEM SET max_wal_senders = 10;
ALTER SYSTEM SET max_replication_slots = 10;
ALTER SYSTEM SET hot_standby = on;

-- ============================================
-- 7. Refresh Materialized Views
-- ============================================

REFRESH MATERIALIZED VIEW CONCURRENTLY user_activity_summary;
REFRESH MATERIALIZED VIEW CONCURRENTLY conversation_statistics;

-- ============================================
-- 8. Analyze and Vacuum
-- ============================================

VACUUM ANALYZE public.users;
VACUUM ANALYZE public.messages;
VACUUM ANALYZE public.conversations;
VACUUM ANALYZE public.contacts;
VACUUM ANALYZE public.otp_verifications;

-- ============================================
-- 9. Create Maintenance Jobs
-- ============================================

-- Auto-analyze tables
ALTER TABLE public.users SET (autovacuum_analyze_scale_factor = 0.01);
ALTER TABLE public.messages SET (autovacuum_analyze_scale_factor = 0.01);
ALTER TABLE public.conversations SET (autovacuum_analyze_scale_factor = 0.01);

-- ============================================
-- 10. Add Foreign Key Constraints with Indexes
-- ============================================

-- Messages foreign keys
ALTER TABLE public.messages
ADD CONSTRAINT fk_messages_conversation FOREIGN KEY (conversation_id) 
REFERENCES public.conversations(id) ON DELETE CASCADE;

ALTER TABLE public.messages
ADD CONSTRAINT fk_messages_sender FOREIGN KEY (sender_id) 
REFERENCES public.users(id) ON DELETE CASCADE;

-- Conversations foreign keys
ALTER TABLE public.conversations
ADD CONSTRAINT fk_conversations_user1 FOREIGN KEY (user1_id) 
REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE public.conversations
ADD CONSTRAINT fk_conversations_user2 FOREIGN KEY (user2_id) 
REFERENCES public.users(id) ON DELETE CASCADE;

-- Contacts foreign keys
ALTER TABLE public.contacts
ADD CONSTRAINT fk_contacts_user FOREIGN KEY (user_id) 
REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE public.contacts
ADD CONSTRAINT fk_contacts_contact_user FOREIGN KEY (contact_user_id) 
REFERENCES public.users(id) ON DELETE CASCADE;

-- ============================================
-- 11. Create Stored Procedures for Common Operations
-- ============================================

-- Get user conversations efficiently
CREATE OR REPLACE FUNCTION get_user_conversations(p_user_id INTEGER, p_limit INTEGER = 50)
RETURNS TABLE (
    conversation_id INTEGER,
    other_user_id INTEGER,
    other_user_name VARCHAR,
    last_message TEXT,
    last_message_time TIMESTAMP,
    unread_count BIGINT
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        c.id,
        CASE WHEN c.user1_id = p_user_id THEN c.user2_id ELSE c.user1_id END,
        u.name,
        m.content,
        m.created_at,
        COUNT(CASE WHEN m.read_status != 'Read' THEN 1 END)
    FROM public.conversations c
    LEFT JOIN public.users u ON (u.id = CASE WHEN c.user1_id = p_user_id THEN c.user2_id ELSE c.user1_id END)
    LEFT JOIN public.messages m ON c.id = m.conversation_id
    WHERE c.user1_id = p_user_id OR c.user2_id = p_user_id
    GROUP BY c.id, u.id, u.name, m.id, m.content, m.created_at
    ORDER BY m.created_at DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

-- Get recent messages efficiently
CREATE OR REPLACE FUNCTION get_conversation_messages(p_conversation_id INTEGER, p_limit INTEGER = 100)
RETURNS TABLE (
    message_id INTEGER,
    sender_id INTEGER,
    sender_name VARCHAR,
    content TEXT,
    created_at TIMESTAMP,
    read_status VARCHAR
) AS $$
BEGIN
    RETURN QUERY
    SELECT 
        m.id,
        m.sender_id,
        u.name,
        m.content,
        m.created_at,
        m.read_status
    FROM public.messages m
    JOIN public.users u ON m.sender_id = u.id
    WHERE m.conversation_id = p_conversation_id
    ORDER BY m.created_at DESC
    LIMIT p_limit;
END;
$$ LANGUAGE plpgsql;

-- ============================================
-- 12. Commit Configuration Changes
-- ============================================

SELECT pg_reload_conf();

COMMIT;

