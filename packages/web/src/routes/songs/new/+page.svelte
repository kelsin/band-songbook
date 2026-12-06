<script lang="ts">
  import Editor from "../../../lib/components/Editor.svelte";

  const template = "---\ntitle: New song\n---\n\n## Verse\n[C]Lyrics go here\n";
</script>

<Editor id={null} source={template} version={0} renders={null} />
