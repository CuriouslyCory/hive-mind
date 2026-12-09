import { buttonClassName } from "../../../design-system/button";
import { Hexagon } from "../../../design-system/icon";
import { getFreshLoginSession } from "../../../server/login-session";
import { SignOutButton } from "../sign-out-button";

export async function Viewer() {
  const signedIn = await getFreshLoginSession();
  return signedIn ? <ViewerView name={signedIn.user.name} /> : null;
}

export function ViewerView({ name }: { name: string }) {
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return (
    <>
      <span className="app-viewer">
        <span aria-hidden="true">
          <Hexagon size={28} tone="hive">
            <span className="app-viewer-initial">{initial}</span>
          </Hexagon>
        </span>
        <span className="app-viewer-name">{name}</span>
      </span>
      <SignOutButton className={buttonClassName({ variant: "quiet", size: "sm" })} />
    </>
  );
}
