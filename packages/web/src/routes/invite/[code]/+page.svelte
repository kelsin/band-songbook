<script lang="ts">
  import { onMount } from "svelte";
  import { fetchMe, forgetInviteCode } from "../../../lib/session";

  // The layout remembers the code and signs in; once the session is pending it shows the
  // finish-sign-in screen, which accepts the invite. This page only covers the leftovers.
  let message = $state("Opening your invite…");

  onMount(async () => {
    const me = await fetchMe();
    if (me.kind === "user") {
      forgetInviteCode(sessionStorage);
      message = "You are already a member of this songbook.";
    } else if (me.kind === "offline") {
      message = "Opening an invite needs a connection.";
    }
  });
</script>

<main>
  <p role="status">{message}</p>
  <a href="/">Go to the library</a>
</main>
