<script lang="ts">
  import { page } from "$app/state";
  import PlaylistView from "../../../lib/components/PlaylistView.svelte";
</script>

<PlaylistView id={page.params.id ?? ""} />
