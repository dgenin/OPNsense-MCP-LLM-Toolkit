# Multi-Agent Implementation Workflow

This directory contains the agent role definitions, operational protocols, and instructions for the autonomous multi-agent implementation of the OPNsense MCP server v2.0 modular architecture defined in [PLAN.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/PLAN.md).

---

## 1. Multi-Agent Collaboration Model

The implementation workflow separates responsibilities across three autonomous agent roles:

```
┌─────────────────────────────────────────────────────────────────┐
│                    Workflow Orchestrator                        │
│  - Tracks implementation progress in PLAN.md                    │
│  - Gates phase transitions upon prerequisite completion         │
│  - Dispatches Implementer and Reviewer sub-agents               │
│  - Mediates the 3-cycle review loop & merges accepted branches  │
└────────────────────────────────┬────────────────────────────────┘
                                 │
                 ┌───────────────┴───────────────┐
                 ▼                               ▼
  ┌───────────────────────────────┐ ┌───────────────────────────────┐
  │     Software Implementer      │ │       Software Reviewer       │
  │ - Dedicated git feature branch│ │ - Independent 5-pass audit    │
  │ - Implements phase milestones │ │ - Evaluates logic & security  │
  │ - Builds unit & integration   │ │ - Audits test completeness    │
  │   test suites                 │ │ - Renders ACCEPT / REVISE     │
  │ - Delivers Handoff Report     │ │   verdict (max 3 cycles)      │
  └───────────────────────────────┘ └───────────────────────────────┘
```

---

## 2. Agent Instruction Files

| Role | Instruction File | Primary Responsibilities |
| :--- | :--- | :--- |
| **Orchestrator** | [ORCHESTRATOR.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/agents/ORCHESTRATOR.md) | Master controller. Reads `PLAN.md`, triggers phase transitions, launches sub-agents, manages review loops (max 3 cycles), and merges feature branches. |
| **Implementer** | [IMPLEMENTER.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/agents/IMPLEMENTER.md) | Software engineer. Works on `feature/phase-[N]-[slug]`, implements domain plugins, fixes technical debt/anti-patterns, and writes unit tests. |
| **Reviewer** | [REVIEWER.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/agents/REVIEWER.md) | QA and security auditor. Conducts 5-pass audits on diffs, verifies test execution and coverage, and issues actionable remediation directives. |

---

## 3. End-to-End Phase Lifecycle Walkthrough

```mermaid
sequenceDiagram
    autonumber
    actor User as User / Master Agent
    participant Orch as Orchestrator Agent
    participant Plan as PLAN.md
    participant Imp as Implementer Agent
    participant Rev as Reviewer Agent
    participant Git as Git Repository

    User->>Orch: Start Implementation Workflow
    Orch->>Plan: Read current implementation state
    Note over Orch: Determine Next Phase (e.g. Phase 1)
    
    rect rgb(240, 248, 255)
        Note over Orch,Imp: Phase Execution Cycle (Max 3 iterations)
        Orch->>Git: Ensure clean base branch (main)
        Orch->>Imp: Launch Implementer (Phase spec, feature branch)
        Imp->>Git: git checkout -b feature/phase-N-slug
        Imp->>Imp: Code implementation & Unit test development
        Imp->>Git: Run npm test & commit changes
        Imp-->>Orch: Submit Phase Handoff Report
        
        Orch->>Rev: Launch Reviewer (Diff, Spec, Handoff Report)
        Rev->>Git: Audit code & run test suite
        Rev-->>Orch: Submit Review Report (VERDICT: ACCEPT or REVISE)
        
        alt Verdict is REVISE and Cycle < 3
            Orch->>Imp: Forward Reviewer findings for remediation
            Imp->>Imp: Apply targeted fixes & re-test
            Imp-->>Orch: Submit Revision Response Report
        else Verdict is REVISE and Cycle == 3
            Orch->>Plan: Mark Phase as [!] Blocked (Deadlock)
            Orch-->>User: Halt execution & await user guidance
        else Verdict is ACCEPT
            Orch->>Git: Merge feature/phase-N-slug into main
            Orch->>Plan: Mark Phase as [x] Completed
            Note over Orch: Advance to Phase N+1
        end
    end
```

---

## 4. How to Run the Multi-Agent Workflow

### Method 1: Using the Antigravity Orchestrator Agent
To trigger the orchestrator via prompt in the chat session:
```text
Load agents/ORCHESTRATOR.md and execute the implementation workflow according to PLAN.md. Begin with the first incomplete phase.
```

### Method 2: Manual Step-by-Step Invocation
1. **Initialize Phase**:
   - Check [PLAN.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/PLAN.md) for the active phase.
   - Launch the Implementer using the template in [ORCHESTRATOR.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/agents/ORCHESTRATOR.md#step-2-initialize-phase--launch-implementer).
2. **Review Work**:
   - Once the Implementer reports completion, launch the Reviewer using the template in [ORCHESTRATOR.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/agents/ORCHESTRATOR.md#step-4-launch-reviewer-agent).
3. **Merge & Advance**:
   - If `ACCEPT`, merge the feature branch and update [PLAN.md](file:///workspace/OPNsense-MCP-LLM-Toolkit/PLAN.md).
   - If `REVISE`, forward feedback (up to 3 times) before halting.
