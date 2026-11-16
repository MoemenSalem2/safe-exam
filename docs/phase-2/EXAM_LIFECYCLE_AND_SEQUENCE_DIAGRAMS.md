# Examination Lifecycle and Sequence Diagrams

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Document ID:** EXAM-SEQ-01  
**Status:** Approved Architectural Baseline  

---

## 1. Authoritative Clock Principles & State Model

A central vulnerability in naive examination systems is trusting client timestamps or allowing browser countdown timers to dictate submission validity. The platform eliminates this vulnerability through strict server-authoritative governance:

1. **Authoritative Server Start Clock:** When an attempt is initiated, the server computes `started_at = NOW()` using its synchronized NTP clock.
2. **Authoritative Server Deadline:** The expiration timestamp is calculated server-side:
   $$\text{expires\_at} = \text{started\_at} + (\text{duration\_minutes} \times \text{INTERVAL '1 minute'})$$
3. **Calculated Remaining Time:** The client never increments or decrements authoritative counters. It calculates remaining time solely against the server's `expires_at` timestamp:
   $$\text{remaining\_seconds} = \max\left(0, \; \text{expires\_at} - \text{NOW}_{\text{server}}\right)$$
4. **Server-Side Grading Integrity:** Grades are calculated purely server-side by the grading service in PostgreSQL transactions. Clients never submit score values or pass/fail determinations.

```mermaid
stateDiagram-v2
    [*] --> NOT_STARTED
    NOT_STARTED --> IN_PROGRESS: POST /api/v1/attempts [Verify Enrollment & Partial Unique Index]
    IN_PROGRESS --> IN_PROGRESS: PUT /api/v1/attempts/:id/answers/:questionId [NOW <= expires_at + 15s]
    IN_PROGRESS --> SUBMITTED: POST /api/v1/attempts/:id/submit [Student Manual Submit]
    IN_PROGRESS --> AUTO_SUBMITTED: Watchdog / Request [NOW > expires_at + 15s]
    IN_PROGRESS --> ABANDONED: Disconnected > 15m past expiry [Watchdog]
    SUBMITTED --> GRADED: Server Deterministic Grading Engine
    AUTO_SUBMITTED --> GRADED: Server Deterministic Grading Engine
    ABANDONED --> GRADED: Grade Persisted Answers As-Is
    GRADED --> [*]
```

---

## 2. Core Examination Sequence Diagrams

### 2.1 Student Authentication & Session Issuance
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Gateway as API Gateway
    participant Auth as Auth Module
    participant DB as PostgreSQL Database

    Student->>Gateway: POST /api/v1/auth/login (email, password)
    Gateway->>Auth: authenticate(email, password)
    Auth->>DB: SELECT id, password_hash, token_version FROM users WHERE email = $1 AND is_active = TRUE
    DB-->>Auth: User Record
    Auth->>Auth: Verify Argon2id Hash (Salt + Memory Parameters)
    alt Hash Matches
        Auth->>Auth: Generate 15-Minute Access JWT (sub, roles, token_version)
        Auth->>Auth: Generate 256-Bit Raw Refresh Token & Family UUID
        Auth->>DB: INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
        DB-->>Auth: Persisted
        Auth-->>Gateway: Access JWT + Set-Cookie (__Host-refresh_token)
        Gateway-->>Student: HTTP 200 OK + JWT in Response Body + Hardened Cookie
    else Hash Mismatch
        Auth-->>Gateway: Invalid Credentials
        Gateway-->>Student: HTTP 401 Unauthorized (Generic Error)
    end
```

### 2.2 Starting an Exam Attempt
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Gateway as API Gateway
    participant ExamService as Exam Lifecycle Service
    participant DB as PostgreSQL Database

    Student->>Gateway: POST /api/v1/attempts (exam_id) [Bearer JWT]
    Gateway->>ExamService: startAttempt(student_id, exam_id)
    Note over ExamService,DB: Enforce Enrollment & Schedule Window
    ExamService->>DB: SELECT * FROM exams e JOIN exam_assignments a ON e.id = a.exam_id WHERE e.id = $1 AND a.student_id = $2 FOR SHARE
    DB-->>ExamService: Exam Configuration (duration_minutes, max_attempts)
    
    ExamService->>DB: SELECT COUNT(*) FROM exam_attempts WHERE exam_id = $1 AND student_id = $2 AND status != 'IN_PROGRESS'
    DB-->>ExamService: Completed Attempts Count (e.g. 0)

    Note over ExamService,DB: Atomic Insert Protected by Partial Unique Index
    ExamService->>DB: INSERT INTO exam_attempts (exam_id, student_id, attempt_number, status, started_at, expires_at) VALUES ($1, $2, 1, 'IN_PROGRESS', NOW(), NOW()+interval) RETURNING id, expires_at
    DB-->>ExamService: Attempt Initialized (attempt_id, expires_at)

    ExamService->>DB: INSERT INTO exam_recordings (attempt_id, student_id, exam_id, recording_status, lease_expires_at) VALUES ($attempt_id, $student_id, $exam_id, 'INITIATED', NOW()+10m)
    DB-->>ExamService: Recording Initialized

    ExamService->>DB: SELECT id, question_order, question_text, points FROM questions WHERE exam_id = $1 ORDER BY question_order
    ExamService->>DB: SELECT id, question_id, option_order, option_text FROM answer_options WHERE question_id IN (...) ORDER BY option_order
    Note over ExamService: Answer keys (is_correct) are stripped from memory!
    DB-->>ExamService: Sanitized Questions & Options
    ExamService-->>Student: HTTP 201 Created (attempt_id, expires_at, questions without answers)
```

### 2.3 Loading Questions & Sanitized Display
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Gateway as API Gateway
    participant ExamService as Exam Lifecycle Service
    participant DB as PostgreSQL Database

    Student->>Gateway: GET /api/v1/attempts/:id/questions [Bearer JWT]
    Gateway->>ExamService: getAttemptQuestions(attempt_id, student_id)
    ExamService->>DB: SELECT status, expires_at FROM exam_attempts WHERE id = $1 AND student_id = $2
    DB-->>ExamService: Attempt Record (status: IN_PROGRESS)
    
    ExamService->>DB: SELECT q.id, q.question_order, q.question_text, q.question_type, q.points, opt.id AS opt_id, opt.option_order, opt.option_text FROM questions q JOIN answer_options opt ON q.id = opt.question_id WHERE q.exam_id = $exam_id ORDER BY q.question_order, opt.option_order
    Note over ExamService: Projection strictly excludes opt.is_correct and opt.explanation
    DB-->>ExamService: Sanitized Question List
    ExamService-->>Student: HTTP 200 OK (Questions & Options Payload)
```

### 2.4 Saving Answers (Idempotent Autosave with Concurrency Locking)
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Gateway as API Gateway
    participant ExamService as Exam Lifecycle Service
    participant DB as PostgreSQL Database

    Student->>Gateway: PUT /api/v1/attempts/:id/answers/:questionId (selected_options: ["opt1"]) [Bearer JWT]
    Gateway->>ExamService: saveAnswer(attempt_id, questionId, selected_options, student_id)
    Note over ExamService,DB: Concurrency Row Lock
    ExamService->>DB: SELECT status, expires_at FROM exam_attempts WHERE id = $1 AND student_id = $2 FOR UPDATE
    DB-->>ExamService: Attempt Status: IN_PROGRESS, expires_at: 2026-11-15T15:30:00Z
    
    Note over ExamService: Authoritative Deadline Check: NOW() <= expires_at + 15s
    alt Within Allowed Window
        ExamService->>DB: INSERT INTO attempt_answers (attempt_id, question_id, selected_options, saved_at) VALUES ($1, $2, $3, NOW()) ON CONFLICT (attempt_id, question_id) DO UPDATE SET selected_options = EXCLUDED.selected_options, saved_at = NOW()
        DB-->>ExamService: Persisted
        ExamService-->>Student: HTTP 200 OK (Saved At: 2026-11-15T14:15:32Z)
    else Deadline Expired
        ExamService-->>Student: HTTP 403 Forbidden (Attempt Expired - Answer Rejected)
    end
```

### 2.5 Navigating Between Questions (Client Flow)
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant ClientStore as Client React State
    participant API as Backend Autosave API

    Note over Student,ClientStore: Student clicks "Next Question" (Q1 -> Q2)
    ClientStore->>ClientStore: Render Q2 view immediately (Zero UI latency)
    alt Q1 modified by student
        ClientStore->>API: PUT /api/v1/attempts/:id/answers/q1 (selected_options)
        alt Network Success
            API-->>ClientStore: HTTP 200 OK (Saved)
            ClientStore->>ClientStore: Update status badge: "Saved"
        else Network Drop
            API--xClientStore: Network Timeout
            ClientStore->>ClientStore: Buffer in IndexedDB backlog & show "Reconnecting..."
        end
    end
```

### 2.6 Exam Submission (Manual Student Submission)
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Gateway as API Gateway
    participant ExamService as Exam Lifecycle Service
    participant GradingService as Grading Engine
    participant DB as PostgreSQL Database

    Student->>Gateway: POST /api/v1/attempts/:id/submit [Bearer JWT]
    Gateway->>ExamService: submitAttempt(attempt_id, student_id)
    ExamService->>DB: SELECT status, expires_at FROM exam_attempts WHERE id = $1 AND student_id = $2 FOR UPDATE
    DB-->>ExamService: Attempt Record (IN_PROGRESS)

    ExamService->>DB: UPDATE exam_attempts SET status = 'SUBMITTED', submitted_at = NOW(), updated_at = NOW() WHERE id = $1
    DB-->>ExamService: Attempt Status Updated

    Note over ExamService,GradingService: Trigger Server-Side Grading
    ExamService->>GradingService: gradeAttempt(attempt_id)
    GradingService->>DB: Execute Deterministic Grading Transaction
    DB-->>GradingService: total_score, percentage_score, is_passed
    ExamService-->>Student: HTTP 200 OK (Attempt Finalized, submitted_at confirmed)
```

### 2.7 Automatic Submission Upon Timer Expiration
```mermaid
sequenceDiagram
    autonumber
    participant Watchdog as Backend Background Watchdog
    participant ExamService as Exam Lifecycle Service
    participant GradingService as Grading Engine
    participant DB as PostgreSQL Database

    loop Every 15 Seconds
        Watchdog->>DB: SELECT id, expires_at FROM exam_attempts WHERE status = 'IN_PROGRESS' AND expires_at + INTERVAL '15 seconds' < NOW()
        DB-->>Watchdog: List of Stalled/Expired Attempts
        loop For Each Expired Attempt
            Watchdog->>DB: UPDATE exam_attempts SET status = 'AUTO_SUBMITTED', submitted_at = expires_at WHERE id = $attempt_id AND status = 'IN_PROGRESS'
            DB-->>Watchdog: Updated
            Watchdog->>GradingService: gradeAttempt(attempt_id)
            GradingService->>DB: Persist Grades & Evaluate Risk
        end
    end
```

### 2.8 Server-Side Deterministic Grading Engine
```mermaid
sequenceDiagram
    autonumber
    participant Grading as Grading Service
    participant DB as PostgreSQL Database

    Grading->>DB: SELECT a.id, a.exam_id, ans.question_id, ans.selected_options, q.question_type, q.points, opt.id AS opt_id, opt.is_correct FROM exam_attempts a JOIN attempt_answers ans ON a.id = ans.attempt_id JOIN questions q ON ans.question_id = q.id JOIN answer_options opt ON q.id = opt.question_id WHERE a.id = $attempt_id
    DB-->>Grading: Full Question Key and Student Selections

    loop For Each Answered Question
        alt Single Choice / True-False
            Note over Grading: Selected == Correct ? Full Points : 0 Points
        else Multiple Choice
            Note over Grading: Partial Credit: (Correct_Selected - Incorrect_Selected) / Total_Correct * Points<br/>Floored at 0.00 Points
        end
    end

    Grading->>Grading: Calculate total_score, percentage_score = (total_score / exam_max_points) * 100
    Grading->>Grading: Evaluate is_passed = (percentage_score >= exam.passing_score)

    Grading->>DB: UPDATE exam_attempts SET total_score = $total, percentage_score = $pct, is_passed = $pass WHERE id = $attempt_id
    DB-->>Grading: Final Grades Committed
```

### 2.9 Retaking an Exam (Sequential Attempt Lifecycle)
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Gateway as API Gateway
    participant ExamService as Exam Lifecycle Service
    participant DB as PostgreSQL Database

    Student->>Gateway: POST /api/v1/attempts (exam_id) [Attempt #2]
    Gateway->>ExamService: startAttempt(student_id, exam_id)
    
    ExamService->>DB: SELECT max_attempts FROM exams WHERE id = $1
    DB-->>ExamService: max_attempts = 2

    ExamService->>DB: SELECT COUNT(*) FROM exam_attempts WHERE exam_id = $1 AND student_id = $2
    DB-->>ExamService: Completed count = 1 (Attempt #1 is SUBMITTED)

    Note over ExamService: Attempt #1 is SUBMITTED, so partial unique index idx_one_active_attempt_per_student DOES NOT MATCH!
    ExamService->>DB: INSERT INTO exam_attempts (exam_id, student_id, attempt_number, status, started_at, expires_at) VALUES ($1, $2, 2, 'IN_PROGRESS', NOW(), NOW()+duration)
    DB-->>ExamService: Attempt #2 Initialized (attempt_id_2)

    ExamService-->>Student: HTTP 201 Created (Attempt #2 Initialized)
```

### 2.10 Instructor Publishing an Exam
```mermaid
sequenceDiagram
    autonumber
    actor Instructor as Course Instructor
    participant Gateway as API Gateway
    participant ExamService as Exam Lifecycle Service
    participant DB as PostgreSQL Database

    Instructor->>Gateway: POST /api/v1/exams/:id/publish [Bearer JWT]
    Gateway->>ExamService: publishExam(exam_id, instructor_id)
    
    ExamService->>DB: SELECT instructor_id, is_published FROM exams WHERE id = $1
    DB-->>ExamService: Exam Record
    Note over ExamService: Ownership Check: exam.instructor_id == req.user.id

    ExamService->>DB: SELECT COUNT(*) FROM questions WHERE exam_id = $1
    DB-->>ExamService: Question Count (e.g. 25)
    Note over ExamService: Validation: Question count must be > 0

    ExamService->>DB: UPDATE exams SET is_published = TRUE, access_version = access_version + 1, updated_at = NOW() WHERE id = $1
    ExamService->>DB: INSERT INTO audit_logs (actor_id, target_type, target_id, action) VALUES ($instructor_id, 'EXAM', $exam_id, 'PUBLISH')
    DB-->>ExamService: Committed
    ExamService-->>Instructor: HTTP 200 OK (Exam Published)
```

---

## 3. Summary of Authoritative State Boundaries

| Metric / Dimension | Single Source of Truth | Client Role | Security Safeguard |
| :--- | :--- | :--- | :--- |
| **Exam Start Time** | PostgreSQL `exam_attempts.started_at` (`NOW()`) | Read-only reception in response payload | Rejects client-supplied start timestamps. |
| **Exam Deadline** | PostgreSQL `exam_attempts.expires_at` | Renders countdown bar relative to deadline | Deadline cannot be manipulated by client OS clock changes. |
| **Remaining Time** | Server difference: `expires_at - NOW()` | Re-synchronizes countdown on every heartbeat | Tampering with local timer causes zero server deadline change. |
| **Submission Time** | PostgreSQL `exam_attempts.submitted_at` (`NOW()`) | Receives receipt timestamp | Strict 15-second grace window prevents late submissions. |
| **Final Grade** | Server Grading Engine in PostgreSQL transaction | Displays final grade in history view | Client never calculates, submits, or modifies score fields. |