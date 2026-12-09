import { Button } from "../../../../design-system/button";

export default function NotFound() {
  return (
    <div className="app-message">
      <h1>Not found</h1>
      <p>This page does not exist, or you do not have access to it.</p>
      <p>
        <Button href="/">Back to your Projects</Button>
      </p>
    </div>
  );
}
