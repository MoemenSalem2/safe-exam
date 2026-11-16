# Project Overview: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring

## 1. Executive Overview
The **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring** is a modern, web-based examination management and proctoring solution designed for academic institutions. The platform addresses the critical tension in remote higher education: the necessity of maintaining academic integrity during unproctored online assessments versus the ethical, technical, and legal necessity of respecting student privacy, accessibility, and computational constraints.

Traditional commercial remote proctoring systems (e.g., Proctorio, Honorlock, Respondus) rely on invasive kernel-level drivers, full-system surveillance, continuous high-bandwidth video/audio streaming to third-party cloud servers, and opaque artificial intelligence algorithms that claim to detect "suspicion" or "abnormal gaze." Such systems violate European and Polish privacy regulations (GDPR), introduce severe bias against neurodivergent students or students with non-standard hardware/environments, and present single points of failure.

Conversely, standard Learning Management Systems (LMS) such as Moodle, Canvas, or Google Forms offer virtually zero behavioral telemetry, making unauthorized collaboration, question leaks, and external reference searching trivial.

This platform bridges that gap by implementing a **privacy-preserving, client-side behavioral telemetry pipeline** coupled with an **explainable, deterministic server-side Behavioral Risk Scoring Engine**.

---

## 2. Core Stakeholders and Problem Definition

### 2.1 The Problem
In online examinations:
1. **Academic Dishonesty Risk:** Students can easily open search engines, collaborative messaging tools, or external notes in parallel tabs or separate windows, copy-paste questions into AI tools, or abandon the test window.
2. **Surveillance Backlash:** Invasive proctoring software triggers severe student anxiety, false accusations, privacy complaints, and institutional liability under EU data protection law.
3. **Black-Box Opacity:** Instructors cannot explain or defend why an automated algorithm flagged a student, making disciplinary enforcement legally untenable.

### 2.2 Intended User Roles
- **Student (Examinee):**
  - Authenticates via secure credentials.
  - Reviews exam rules, technical requirements, and explicit privacy disclosure.
  - Takes examinations within an authoritative server-enforced time limit.
  - Receives clear feedback on connection status and question progress.
  - Submits attempts and reviews published grades and historical results.
- **Instructor / Administrator:**
  - Manages courses, question banks, and exam configurations.
  - Defines scheduling, durations, and passing criteria.
  - Publishes and archives examinations.
  - Reviews student submissions, automated grades, and behavioral audit logs.
  - Evaluates transparent, explainable behavioral risk scores with chronological event timelines.
  - Retains full human authority over academic integrity determinations.

---

## 3. Academic and Practical Contribution
- **Academic Thesis Contribution:**
  - Proves the viability of client-side, on-device computer vision inference (MediaPipe) for ephemeral face presence detection without video storage or server transmission.
  - Formalizes a deterministic, multi-factor behavioral risk heuristic that guarantees explainability under GDPR Article 22.
  - Evaluates real-world browser event reliability, measuring false-positive boundaries of the Page Visibility API, DOM focus/blur events, and client interaction dwell times.
- **Practical Engineering Value:**
  - Delivers a zero-install, institution-owned web application running in standard modern browsers.
  - Eliminates costly cloud video streaming infrastructure.
  - Adheres strictly to the principles of the Polish Data Protection Authority (UODO) and EU GDPR.

---

## 4. Architectural High-Level Topology
The system follows a clean client-server architecture:
- **Frontend SPA (React):** Single-page application providing student examination views, real-time client-side event capture (clipboard, visibility, blur, timing), on-device camera inference (MediaPipe Face Detection), and instructor management dashboards.
- **Backend API (Node.js & Express.js):** Authoritative REST API enforcing state machine transitions for exam attempts, server-side timing validation, automated objective grading, authenticated RBAC, and secure behavioral event ingestion.
- **Database (PostgreSQL):** Relational persistence layer storing users, exam configurations, question banks, student attempts, event audit trails, and computed risk score breakdowns.
- **Risk Scoring Service:** Modular calculation engine that processes raw event streams, applies cooldown deduplication and duration normalization, and outputs a transparent 0–100 risk score with human-readable factor attribution.
