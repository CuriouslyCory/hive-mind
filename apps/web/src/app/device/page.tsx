import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";
import { Alert, Button, Input } from "../../design-system";
import { auth } from "../../server/auth";
import { formatUserCode, viewDeviceRequest } from "../../server/device-approval";
import { requireLoginSession } from "../../server/login-session";
import { SiteHeader, SitePage } from "../../site";
import "./device.css";
import { DecisionForm } from "./decision-form";

export const metadata: Metadata = { title: "Sign in the CLI · hive-mind" };

export default function DevicePage({ searchParams }: PageProps<"/device">) {
  return (
    <SitePage className="hm-device" mainId="device" mainClassName="dv-main" header={<SiteHeader />}>
      <div className="dv-card">
        <h1 className="hm-text-heading-md">Sign in the hive-mind CLI</h1>
        <Suspense fallback={<p className="dv-muted">Loading…</p>}>
          <DeviceRequest searchParams={searchParams} />
        </Suspense>
      </div>
    </SitePage>
  );
}

async function DeviceRequest({
  searchParams,
}: {
  searchParams: PageProps<"/device">["searchParams"];
}) {
  const param = (await searchParams).user_code;
  const rawUserCode = Array.isArray(param) ? param[0] : param;
  const { user } = await requireLoginSession(
    rawUserCode === undefined
      ? "/device"
      : `/device?${new URLSearchParams({ user_code: rawUserCode })}`,
  );
  if (rawUserCode === undefined || rawUserCode === "") return <UserCodeForm />;

  const request = await viewDeviceRequest(auth, await headers(), rawUserCode);
  switch (request.kind) {
    case "review":
      return (
        <>
          <p>A hive-mind command-line tool is asking to sign in as you.</p>
          <p className="dv-code">
            Code: <strong className="hm-text-code">{formatUserCode(request.userCode)}</strong>
          </p>
          <p>
            Check that this is the code shown in your terminal. Approve only if you ran{" "}
            <code>hivemind login</code> yourself, just now.
          </p>
          <p className="dv-muted">
            Approving gives the CLI (client <code>{request.clientId}</code>) a login session as{" "}
            {user.name} ({user.email}). It can do anything you can do in hive-mind, in every
            organization you belong to, until it expires or you run <code>hivemind logout</code>.
          </p>
          <DecisionForm userCode={request.userCode} />
        </>
      );
    case "decided":
      return (
        <Alert tone={request.status === "approved" ? "success" : "info"}>
          {request.status === "approved"
            ? "This request was already approved. Return to your terminal."
            : "This request was denied."}
        </Alert>
      );
    case "unavailable":
      return <Alert tone="danger">This code cannot be approved from this account.</Alert>;
    case "expired":
      return (
        <Alert tone="danger">
          This code has expired. Run <code>hivemind login</code> again to get a new one.
        </Alert>
      );
    case "invalid":
      return (
        <>
          <Alert tone="danger" id={INVALID_CODE_ID}>
            That code was not found. Check the code shown in your terminal.
          </Alert>
          <UserCodeForm rejectedCode={rawUserCode} />
        </>
      );
  }
}

const INVALID_CODE_ID = "device-code-invalid";

function UserCodeForm({ rejectedCode }: { rejectedCode?: string }) {
  const rejected = rejectedCode !== undefined;
  return (
    <form className="dv-form" method="get" action="/device">
      <Input
        label="Code from your terminal"
        name="user_code"
        defaultValue={rejectedCode}
        invalid={rejected}
        aria-describedby={rejected ? INVALID_CODE_ID : undefined}
        required
        maxLength={64}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        mono
      />
      <Button type="submit" variant="primary">
        Continue
      </Button>
    </form>
  );
}
