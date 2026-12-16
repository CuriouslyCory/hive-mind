import { eventIterator, oc } from "@orpc/contract";
import {
  adrPageSchema,
  getAdrInputSchema,
  getAdrOutputSchema,
  listAdrsInputSchema,
  reserveAdrInputSchema,
  reserveAdrOutputSchema,
  syncAdrsInputSchema,
  syncAdrsOutputSchema,
  uploadAdrContentsInputSchema,
  uploadAdrContentsOutputSchema,
} from "./adr-api.ts";
import { listOrganizationsInputSchema, meOutputSchema, organizationPageSchema } from "./auth.ts";
import {
  backlogHistoryInputSchema,
  backlogHistorySchema,
  changeBacklogInputSchema,
  changeBacklogOutputSchema,
  pickupInputSchema,
  pickupSchema,
  recommendationsSchema,
  recommendInputSchema,
} from "./backlog.ts";
import { apiErrorMap } from "./errors.ts";
import {
  appendPlanLogInputSchema,
  appendPlanLogOutputSchema,
  eventPageSchema,
  listPlanLogInputSchema,
  listProjectEventsInputSchema,
  listSessionEventsInputSchema,
  recordPlanDecisionInputSchema,
  recordPlanDecisionOutputSchema,
} from "./event.ts";
import { eventStreamFrameSchema, streamProjectEventsInputSchema } from "./event-stream.ts";
import {
  createProjectKeyInputSchema,
  createProjectKeyOutputSchema,
  listProjectKeysInputSchema,
  projectKeyPageSchema,
  revokeProjectKeyInputSchema,
  revokeProjectKeyOutputSchema,
} from "./keys.ts";
import {
  createPlanInputSchema,
  createPlanOutputSchema,
  getPlanInputSchema,
  listPlansInputSchema,
  planPageSchema,
  planSchema,
  setPlanStatusInputSchema,
  setPlanStatusOutputSchema,
  updatePlanInputSchema,
  updatePlanOutputSchema,
} from "./plan.ts";
import {
  createProjectInputSchema,
  createProjectOutputSchema,
  getProjectInputSchema,
  listProjectsInputSchema,
  projectPageSchema,
  projectSchema,
} from "./project.ts";
import {
  addSessionScopeInputSchema,
  addSessionScopeOutputSchema,
  checkSessionOverlapsInputSchema,
  collectionOutputSchema,
  finalizeCollectionInputSchema,
  listSessionScopesInputSchema,
  overlapPageSchema,
  registerCollectionManifestInputSchema,
  removeSessionScopeInputSchema,
  removeSessionScopeOutputSchema,
  scopePageSchema,
  uploadCollectionBatchInputSchema,
  uploadCollectionBatchOutputSchema,
} from "./scope.ts";
import {
  appendScratchpadNoteInputSchema,
  appendScratchpadNoteOutputSchema,
  archiveScratchpadInputSchema,
  createScratchpadInputSchema,
  createScratchpadOutputSchema,
  getProjectBriefingInputSchema,
  getScratchpadInputSchema,
  getScratchpadOutputSchema,
  listScratchpadNotesInputSchema,
  listScratchpadRevisionsInputSchema,
  listScratchpadsInputSchema,
  pinScratchpadInputSchema,
  projectBriefingSchema,
  scratchpadChangeOutputSchema,
  scratchpadNotePageSchema,
  scratchpadPageSchema,
  scratchpadRevisionPageSchema,
  updateScratchpadInputSchema,
} from "./scratchpad.ts";
import {
  attachSessionInputSchema,
  endSessionInputSchema,
  endSessionOutputSchema,
  getSessionInputSchema,
  heartbeatSessionInputSchema,
  heartbeatSessionOutputSchema,
  listSessionClaimsInputSchema,
  listSessionsInputSchema,
  sessionChangeOutputSchema,
  sessionPageSchema,
  sessionSchema,
  startSessionInputSchema,
  startSessionOutputSchema,
  updateSessionInputSchema,
} from "./session.ts";
import { getProjectStatusInputSchema, projectStatusSchema } from "./status.ts";
import {
  addTaskInputSchema,
  addTaskOutputSchema,
  blockTaskInputSchema,
  claimTaskInputSchema,
  claimTaskOutputSchema,
  completeTaskInputSchema,
  listPlanTasksInputSchema,
  releaseTaskInputSchema,
  startTaskInputSchema,
  taskActionOutputSchema,
  taskPageSchema,
} from "./task.ts";
import {
  recordUsageInputSchema,
  recordUsageOutputSchema,
  usageReportInputSchema,
  usageReportSchema,
} from "./usage.ts";

export const API_BASE_PATH = "/api/v1";

const base = oc.errors(apiErrorMap);

export const apiContract = {
  me: base
    .route({
      method: "GET",
      path: "/me",
      successStatus: 200,
      operationId: "getMe",
      tags: ["Identity"],
      summary: "Describe the caller's principal",
    })
    .output(meOutputSchema),

  organizations: {
    list: base
      .route({
        method: "GET",
        path: "/organizations",
        successStatus: 200,
        operationId: "listOrganizations",
        tags: ["Identity"],
        summary: "List the caller's Organizations (user principals only)",
      })
      .input(listOrganizationsInputSchema)
      .output(organizationPageSchema),
  },

  projects: {
    list: base
      .route({
        method: "GET",
        path: "/projects",
        successStatus: 200,
        operationId: "listProjects",
        tags: ["Projects"],
        summary: "List Projects the caller can access (user principals only)",
      })
      .input(listProjectsInputSchema)
      .output(projectPageSchema),

    create: base
      .route({
        method: "POST",
        path: "/projects",
        successStatus: 200,
        operationId: "createProject",
        tags: ["Projects"],
        summary: "Create a Project, or return the equivalent existing one",
      })
      .input(createProjectInputSchema)
      .output(createProjectOutputSchema),

    get: base
      .route({
        method: "GET",
        path: "/projects/{id}",
        successStatus: 200,
        operationId: "getProject",
        tags: ["Projects"],
        summary: "Get a Project",
      })
      .input(getProjectInputSchema)
      .output(projectSchema),

    keys: {
      list: base
        .route({
          method: "GET",
          path: "/projects/{id}/keys",
          successStatus: 200,
          operationId: "listProjectKeys",
          tags: ["Project keys"],
          summary: "List a Project's active keys, without secrets (owners only)",
        })
        .input(listProjectKeysInputSchema)
        .output(projectKeyPageSchema),

      create: base
        .route({
          method: "POST",
          path: "/projects/{id}/keys",
          successStatus: 201,
          operationId: "createProjectKey",
          tags: ["Project keys"],
          summary: "Create a Project key; the response holds the raw key once (owners only)",
        })
        .input(createProjectKeyInputSchema)
        .output(createProjectKeyOutputSchema),

      revoke: base
        .route({
          method: "DELETE",
          path: "/projects/{id}/keys/{keyId}",
          successStatus: 200,
          operationId: "revokeProjectKey",
          tags: ["Project keys"],
          summary: "Revoke a Project key (owners only)",
        })
        .input(revokeProjectKeyInputSchema)
        .output(revokeProjectKeyOutputSchema),
    },

    plans: {
      list: base
        .route({
          method: "GET",
          path: "/projects/{id}/plans",
          successStatus: 200,
          operationId: "listPlans",
          tags: ["Plans"],
          summary: "List a Project's Plans",
        })
        .input(listPlansInputSchema)
        .output(planPageSchema),

      create: base
        .route({
          method: "POST",
          path: "/projects/{id}/plans",
          successStatus: 200,
          operationId: "createPlan",
          tags: ["Plans"],
          summary: "Create a Plan, or return the one created with this ID",
        })
        .input(createPlanInputSchema)
        .output(createPlanOutputSchema),

      get: base
        .route({
          method: "GET",
          path: "/projects/{id}/plans/{planRef}",
          successStatus: 200,
          operationId: "getPlan",
          tags: ["Plans"],
          summary: "Get a Plan by key (PLAN-N) or UUID, without its Tasks or Events",
        })
        .input(getPlanInputSchema)
        .output(planSchema),

      update: base
        .route({
          method: "PATCH",
          path: "/projects/{id}/plans/{planRef}",
          successStatus: 200,
          operationId: "updatePlan",
          tags: ["Plans"],
          summary: "Edit a Plan's title or body",
        })
        .input(updatePlanInputSchema)
        .output(updatePlanOutputSchema),

      setStatus: base
        .route({
          method: "POST",
          path: "/projects/{id}/plans/{planRef}/status",
          successStatus: 200,
          operationId: "setPlanStatus",
          tags: ["Plans"],
          summary: "Move a Plan to another lifecycle status",
        })
        .input(setPlanStatusInputSchema)
        .output(setPlanStatusOutputSchema),

      log: {
        list: base
          .route({
            method: "GET",
            path: "/projects/{id}/plans/{planRef}/log",
            successStatus: 200,
            operationId: "listPlanLog",
            tags: ["Plans"],
            summary: "List a Plan's activity, log entries included",
          })
          .input(listPlanLogInputSchema)
          .output(eventPageSchema),

        append: base
          .route({
            method: "POST",
            path: "/projects/{id}/plans/{planRef}/log",
            successStatus: 200,
            operationId: "appendPlanLog",
            tags: ["Plans"],
            summary: "Append a markdown entry to a Plan's log",
          })
          .input(appendPlanLogInputSchema)
          .output(appendPlanLogOutputSchema),
      },

      decisions: {
        record: base
          .route({
            method: "POST",
            path: "/projects/{id}/plans/{planRef}/decisions",
            successStatus: 200,
            operationId: "recordPlanDecision",
            tags: ["Plans"],
            summary: "Record a one-line decision against a Plan",
          })
          .input(recordPlanDecisionInputSchema)
          .output(recordPlanDecisionOutputSchema),
      },

      tasks: {
        list: base
          .route({
            method: "GET",
            path: "/projects/{id}/plans/{planRef}/tasks",
            successStatus: 200,
            operationId: "listPlanTasks",
            tags: ["Tasks"],
            summary: "List a Plan's Tasks in order",
          })
          .input(listPlanTasksInputSchema)
          .output(taskPageSchema),

        add: base
          .route({
            method: "POST",
            path: "/projects/{id}/plans/{planRef}/tasks",
            successStatus: 200,
            operationId: "addTask",
            tags: ["Tasks"],
            summary: "Add a Task to a Plan, or return the one added with this ID",
          })
          .input(addTaskInputSchema)
          .output(addTaskOutputSchema),
      },
    },

    tasks: {
      claim: base
        .route({
          method: "POST",
          path: "/projects/{id}/tasks/{taskId}/claim",
          successStatus: 200,
          operationId: "claimTask",
          tags: ["Tasks"],
          summary: "Claim a Task for the caller's Session, or take it over with steal",
        })
        .input(claimTaskInputSchema)
        .output(claimTaskOutputSchema),

      release: base
        .route({
          method: "POST",
          path: "/projects/{id}/tasks/{taskId}/release",
          successStatus: 200,
          operationId: "releaseTask",
          tags: ["Tasks"],
          summary: "Release the caller's Session's claim on a Task",
        })
        .input(releaseTaskInputSchema)
        .output(taskActionOutputSchema),

      start: base
        .route({
          method: "POST",
          path: "/projects/{id}/tasks/{taskId}/start",
          successStatus: 200,
          operationId: "startTask",
          tags: ["Tasks"],
          summary: "Start a claimed Task",
        })
        .input(startTaskInputSchema)
        .output(taskActionOutputSchema),

      block: base
        .route({
          method: "POST",
          path: "/projects/{id}/tasks/{taskId}/block",
          successStatus: 200,
          operationId: "blockTask",
          tags: ["Tasks"],
          summary: "Mark a claimed Task blocked, with a reason",
        })
        .input(blockTaskInputSchema)
        .output(taskActionOutputSchema),

      done: base
        .route({
          method: "POST",
          path: "/projects/{id}/tasks/{taskId}/done",
          successStatus: 200,
          operationId: "completeTask",
          tags: ["Tasks"],
          summary: "Mark a claimed Task done and clear its claim",
        })
        .input(completeTaskInputSchema)
        .output(taskActionOutputSchema),
    },

    sessions: {
      list: base
        .route({
          method: "GET",
          path: "/projects/{id}/sessions",
          successStatus: 200,
          operationId: "listSessions",
          tags: ["Sessions"],
          summary: "List a Project's Sessions, current and past",
        })
        .input(listSessionsInputSchema)
        .output(sessionPageSchema),

      start: base
        .route({
          method: "POST",
          path: "/projects/{id}/sessions",
          successStatus: 200,
          operationId: "startSession",
          tags: ["Sessions"],
          summary: "Start a Session owned by the caller, or return the one started with this ID",
        })
        .input(startSessionInputSchema)
        .output(startSessionOutputSchema),

      get: base
        .route({
          method: "GET",
          path: "/projects/{id}/sessions/{sessionId}",
          successStatus: 200,
          operationId: "getSession",
          tags: ["Sessions"],
          summary: "Get a Session",
        })
        .input(getSessionInputSchema)
        .output(sessionSchema),

      update: base
        .route({
          method: "PATCH",
          path: "/projects/{id}/sessions/{sessionId}",
          successStatus: 200,
          operationId: "updateSession",
          tags: ["Sessions"],
          summary: "Edit the caller's Session's metadata or live status",
        })
        .input(updateSessionInputSchema)
        .output(sessionChangeOutputSchema),

      heartbeat: base
        .route({
          method: "POST",
          path: "/projects/{id}/sessions/{sessionId}/heartbeat",
          successStatus: 200,
          operationId: "heartbeatSession",
          tags: ["Sessions"],
          summary: "Renew the caller's Session and its claims and open a touched-path collection",
        })
        .input(heartbeatSessionInputSchema)
        .output(heartbeatSessionOutputSchema),

      attach: base
        .route({
          method: "POST",
          path: "/projects/{id}/sessions/{sessionId}/attach",
          successStatus: 200,
          operationId: "attachSession",
          tags: ["Sessions"],
          summary: "Set or clear the caller's Session's Plan and Task focus",
        })
        .input(attachSessionInputSchema)
        .output(sessionChangeOutputSchema),

      end: base
        .route({
          method: "POST",
          path: "/projects/{id}/sessions/{sessionId}/end",
          successStatus: 200,
          operationId: "endSession",
          tags: ["Sessions"],
          summary: "End the caller's Session with a summary and release its claims",
        })
        .input(endSessionInputSchema)
        .output(endSessionOutputSchema),

      claims: base
        .route({
          method: "GET",
          path: "/projects/{id}/sessions/{sessionId}/claims",
          successStatus: 200,
          operationId: "listSessionClaims",
          tags: ["Sessions"],
          summary: "List the Tasks a Session holds usable claims on",
        })
        .input(listSessionClaimsInputSchema)
        .output(taskPageSchema),

      events: base
        .route({
          method: "GET",
          path: "/projects/{id}/sessions/{sessionId}/events",
          successStatus: 200,
          operationId: "listSessionEvents",
          tags: ["Events"],
          summary: "List Events a Session acted through or was affected by",
        })
        .input(listSessionEventsInputSchema)
        .output(eventPageSchema),

      overlaps: base
        .route({
          method: "GET",
          path: "/projects/{id}/sessions/{sessionId}/overlaps",
          successStatus: 200,
          operationId: "checkSessionOverlaps",
          tags: ["Scopes"],
          summary: "Compare a Session's Scopes with other live Sessions'",
        })
        .input(checkSessionOverlapsInputSchema)
        .output(overlapPageSchema),

      scopes: {
        list: base
          .route({
            method: "GET",
            path: "/projects/{id}/sessions/{sessionId}/scopes",
            successStatus: 200,
            operationId: "listSessionScopes",
            tags: ["Scopes"],
            summary: "List a Session's declared and touched Scopes",
          })
          .input(listSessionScopesInputSchema)
          .output(scopePageSchema),

        add: base
          .route({
            method: "POST",
            path: "/projects/{id}/sessions/{sessionId}/scopes",
            successStatus: 200,
            operationId: "addSessionScope",
            tags: ["Scopes"],
            summary: "Declare a Scope glob for the caller's Session",
          })
          .input(addSessionScopeInputSchema)
          .output(addSessionScopeOutputSchema),

        remove: base
          .route({
            method: "DELETE",
            path: "/projects/{id}/sessions/{sessionId}/scopes/{scopeId}",
            successStatus: 200,
            operationId: "removeSessionScope",
            tags: ["Scopes"],
            summary: "Remove a declared Scope from the caller's Session",
          })
          .input(removeSessionScopeInputSchema)
          .output(removeSessionScopeOutputSchema),
      },

      collections: {
        manifest: base
          .route({
            method: "POST",
            path: "/projects/{id}/sessions/{sessionId}/collections/{collectionId}/manifest",
            successStatus: 200,
            operationId: "registerCollectionManifest",
            tags: ["Scopes"],
            summary: "Register a touched-path collection's manifest",
          })
          .input(registerCollectionManifestInputSchema)
          .output(collectionOutputSchema),

        batch: base
          .route({
            method: "POST",
            path: "/projects/{id}/sessions/{sessionId}/collections/{collectionId}/batches",
            successStatus: 200,
            operationId: "uploadCollectionBatch",
            tags: ["Scopes"],
            summary: "Upload one batch of a touched-path collection",
          })
          .input(uploadCollectionBatchInputSchema)
          .output(uploadCollectionBatchOutputSchema),

        finalize: base
          .route({
            method: "POST",
            path: "/projects/{id}/sessions/{sessionId}/collections/{collectionId}/finalize",
            successStatus: 200,
            operationId: "finalizeCollection",
            tags: ["Scopes"],
            summary: "Verify a touched-path collection and mark it complete",
          })
          .input(finalizeCollectionInputSchema)
          .output(collectionOutputSchema),
      },
    },

    events: {
      list: base
        .route({
          method: "GET",
          path: "/projects/{id}/events",
          successStatus: 200,
          operationId: "listProjectEvents",
          tags: ["Events"],
          summary: "List a Project's Events, newest first",
        })
        .input(listProjectEventsInputSchema)
        .output(eventPageSchema),
      stream: base
        .route({
          method: "GET",
          path: "/projects/{id}/events/stream",
          successStatus: 200,
          operationId: "streamProjectEvents",
          tags: ["Events"],
          summary: "Stream a Project's Events as Server-Sent Events, resuming from a cursor",
        })
        .input(streamProjectEventsInputSchema)
        .output(eventIterator(eventStreamFrameSchema)),
    },

    usage: {
      record: base
        .route({
          method: "POST",
          path: "/projects/{id}/usage",
          successStatus: 200,
          operationId: "recordUsage",
          tags: ["Usage"],
          summary: "Record one CLI token estimate",
        })
        .input(recordUsageInputSchema)
        .output(recordUsageOutputSchema),
      report: base
        .route({
          method: "GET",
          path: "/projects/{id}/usage",
          successStatus: 200,
          operationId: "usageReport",
          tags: ["Usage"],
          summary: "Group token estimates and coordination signals by source",
        })
        .input(usageReportInputSchema)
        .output(usageReportSchema),
    },
    status: base
      .route({
        method: "GET",
        path: "/projects/{id}/status",
        successStatus: 200,
        operationId: "getProjectStatus",
        tags: ["Status"],
        summary: "Summarize a Project's active Plans, live Sessions, claims and overlaps",
      })
      .input(getProjectStatusInputSchema)
      .output(projectStatusSchema),

    adrs: {
      list: base
        .route({
          method: "GET",
          path: "/projects/{id}/adrs",
          successStatus: 200,
          operationId: "listAdrs",
          tags: ["ADRs"],
          summary: "List a Project's ADRs and ADR reservations, as of the last ADR sync",
        })
        .input(listAdrsInputSchema)
        .output(adrPageSchema),

      reserve: base
        .route({
          method: "POST",
          path: "/projects/{id}/adrs",
          successStatus: 200,
          operationId: "reserveAdr",
          tags: ["ADRs"],
          summary: "Reserve the next ADR number, or return the reservation made with this ID",
        })
        .input(reserveAdrInputSchema)
        .output(reserveAdrOutputSchema),

      get: base
        .route({
          method: "GET",
          path: "/projects/{id}/adrs/{number}",
          successStatus: 200,
          operationId: "getAdr",
          tags: ["ADRs"],
          summary: "Get an ADR by number, with its content as of the last ADR sync",
        })
        .input(getAdrInputSchema)
        .output(getAdrOutputSchema),

      contents: base
        .route({
          method: "POST",
          path: "/projects/{id}/adrs/contents",
          successStatus: 200,
          operationId: "uploadAdrContents",
          tags: ["ADRs"],
          summary: "Upload ADR files for an ADR sync; each is parsed and stored by SHA-256",
        })
        .input(uploadAdrContentsInputSchema)
        .output(uploadAdrContentsOutputSchema),

      sync: base
        .route({
          method: "POST",
          path: "/projects/{id}/adrs/sync",
          successStatus: 200,
          operationId: "syncAdrs",
          tags: ["ADRs"],
          summary: "Replace the ADR copy with the ADR files of one commit",
        })
        .input(syncAdrsInputSchema)
        .output(syncAdrsOutputSchema),
    },

    backlog: {
      pickup: base
        .route({
          method: "POST",
          path: "/projects/{id}/backlog/pickup",
          operationId: "pickupWork",
          successStatus: 200,
          tags: ["Backlog"],
          summary: "Claim and start an exact step or the best eligible step",
        })
        .input(pickupInputSchema)
        .output(pickupSchema),
      recommend: base
        .route({
          method: "GET",
          path: "/projects/{id}/backlog/recommend",
          operationId: "recommendWork",
          successStatus: 200,
          tags: ["Backlog"],
          summary: "Rank ready steps alongside live work",
        })
        .input(recommendInputSchema)
        .output(recommendationsSchema),
      change: base
        .route({
          method: "POST",
          path: "/projects/{id}/backlog",
          successStatus: 200,
          operationId: "changeBacklog",
          tags: ["Backlog"],
          summary: "Apply one change at the expected backlog revision",
        })
        .input(changeBacklogInputSchema)
        .output(changeBacklogOutputSchema),
      history: base
        .route({
          method: "GET",
          path: "/projects/{id}/backlog/history",
          successStatus: 200,
          operationId: "backlogHistory",
          tags: ["Backlog"],
          summary: "Read a backlog revision and its Event, defaulting to the latest",
        })
        .input(backlogHistoryInputSchema)
        .output(backlogHistorySchema),
    },
    scratchpads: {
      list: base
        .route({
          method: "GET",
          path: "/projects/{id}/scratchpads",
          successStatus: 200,
          operationId: "listScratchpads",
          tags: ["Scratchpads"],
          summary: "List a Project's built-in and custom scratchpads, open or archived",
        })
        .input(listScratchpadsInputSchema)
        .output(scratchpadPageSchema),

      create: base
        .route({
          method: "POST",
          path: "/projects/{id}/scratchpads",
          successStatus: 200,
          operationId: "createScratchpad",
          tags: ["Scratchpads"],
          summary: "Create a custom scratchpad, or return the one created with this ID",
        })
        .input(createScratchpadInputSchema)
        .output(createScratchpadOutputSchema),

      get: base
        .route({
          method: "GET",
          path: "/projects/{id}/scratchpads/{padRef}",
          successStatus: 200,
          operationId: "getScratchpad",
          tags: ["Scratchpads"],
          summary: "Get a scratchpad by key or UUID, with a built-in pad's derived view",
        })
        .input(getScratchpadInputSchema)
        .output(getScratchpadOutputSchema),

      update: base
        .route({
          method: "PATCH",
          path: "/projects/{id}/scratchpads/{padRef}",
          successStatus: 200,
          operationId: "updateScratchpad",
          tags: ["Scratchpads"],
          summary: "Replace a scratchpad's title, purpose, body or links at an expected revision",
        })
        .input(updateScratchpadInputSchema)
        .output(scratchpadChangeOutputSchema),

      pin: base
        .route({
          method: "POST",
          path: "/projects/{id}/scratchpads/{padRef}/pin",
          successStatus: 200,
          operationId: "pinScratchpad",
          tags: ["Scratchpads"],
          summary: "Pin a custom scratchpad at a position in the briefing, or unpin it",
        })
        .input(pinScratchpadInputSchema)
        .output(scratchpadChangeOutputSchema),

      archive: base
        .route({
          method: "POST",
          path: "/projects/{id}/scratchpads/{padRef}/archive",
          successStatus: 200,
          operationId: "archiveScratchpad",
          tags: ["Scratchpads"],
          summary:
            "Archive a custom scratchpad at an expected revision; its history stays readable",
        })
        .input(archiveScratchpadInputSchema)
        .output(scratchpadChangeOutputSchema),

      notes: {
        list: base
          .route({
            method: "GET",
            path: "/projects/{id}/scratchpads/{padRef}/notes",
            successStatus: 200,
            operationId: "listScratchpadNotes",
            tags: ["Scratchpads"],
            summary: "List a scratchpad's notes, newest first",
          })
          .input(listScratchpadNotesInputSchema)
          .output(scratchpadNotePageSchema),

        append: base
          .route({
            method: "POST",
            path: "/projects/{id}/scratchpads/{padRef}/notes",
            successStatus: 200,
            operationId: "appendScratchpadNote",
            tags: ["Scratchpads"],
            summary:
              "Append an attributed note to a scratchpad, or return the one added with this ID",
          })
          .input(appendScratchpadNoteInputSchema)
          .output(appendScratchpadNoteOutputSchema),
      },

      revisions: base
        .route({
          method: "GET",
          path: "/projects/{id}/scratchpads/{padRef}/revisions",
          successStatus: 200,
          operationId: "listScratchpadRevisions",
          tags: ["Scratchpads"],
          summary: "List a scratchpad's revisions, newest first",
        })
        .input(listScratchpadRevisionsInputSchema)
        .output(scratchpadRevisionPageSchema),
    },

    briefing: base
      .route({
        method: "GET",
        path: "/projects/{id}/briefing",
        successStatus: 200,
        operationId: "getProjectBriefing",
        tags: ["Scratchpads"],
        summary: "Read the Project plan, active threads and pinned scratchpads in one snapshot",
      })
      .input(getProjectBriefingInputSchema)
      .output(projectBriefingSchema),
  },
};

export type ApiContract = typeof apiContract;
