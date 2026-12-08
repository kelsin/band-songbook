<script lang="ts">
  import { goto } from "$app/navigation";
  import { page } from "$app/state";
  import SetlistView from "../../../lib/components/SetlistView.svelte";
</script>

<SetlistView id={page.params.id ?? ""} ondeleted={() => goto("/setlists")} />
