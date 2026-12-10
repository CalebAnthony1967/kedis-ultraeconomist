-- Migration 016: Chat Feedback and Admin Dashboard Real-Time Logging
-- Purpose: Store user likes, dislikes, and issue feedback comments for chat messages in real time for admin review.

CREATE TABLE IF NOT EXISTS chat_message_feedback (
    id SERIAL PRIMARY KEY,
    thread_id VARCHAR(255) NOT NULL,
    message_id VARCHAR(255),
    user_email VARCHAR(255),
    user_name VARCHAR(255),
    user_role VARCHAR(255),
    feedback_type VARCHAR(50) NOT NULL, -- 'like' | 'dislike'
    issue_comment TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_feedback_thread ON chat_message_feedback(thread_id);
CREATE INDEX IF NOT EXISTS idx_chat_feedback_type ON chat_message_feedback(feedback_type);
