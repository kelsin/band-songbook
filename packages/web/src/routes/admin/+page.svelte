<script lang="ts">
  import { onMount } from "svelte";
  import { api, type User } from "../../lib/api";
  import { getMeta, openLibrary } from "../../lib/db";
  import { failureText } from "../../lib/syncState";

  let admin = $state<boolean | undefined>(undefined);
  let users = $state<User[]>([]);
  let roles = $state<string[]>([]);
  let message = $state("");
  let newRole = $state("");
  let invite = $state("");

  onMount(async () => {
    const db = await openLibrary();
    try {
      admin = (await getMeta(db, "me"))?.isAdmin === true;
    } finally {
      db.close();
    }
    if (!admin) return;
    const [u, r] = await Promise.all([api.users(), api.roles()]);
    if (u.ok) users = u.data.users;
    else message = failureText[u.reason];
    if (r.ok) roles = r.data.roles;
  });

  async function toggle(u: User, role: string, on: boolean) {
    message = "";
    const next = on ? [...u.roles, role] : u.roles.filter((x) => x !== role);
    const r = await api.setUserRoles(u.id, next);
    if (r.ok) users = users.map((x) => (x.id === u.id ? r.data.user : x));
    else message = failureText[r.reason];
  }

  async function defineRole() {
    const name = newRole.trim();
    if (!name) return;
    message = "";
    const r = await api.defineRole(name);
    if (r.ok) {
      roles = r.data.roles;
      newRole = "";
    } else message = failureText[r.reason];
  }

  async function makeInvite() {
    message = "";
    const r = await api.createInvite();
    if (r.ok) invite = r.data.url;
    else message = failureText[r.reason];
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(invite);
    } catch {
      message = "Couldn't copy — select the link and copy manually";
    }
  }
</script>

<main>
  <h1>Admin</h1>
  {#if admin === undefined}
    <p>Loading…</p>
  {:else if !admin}
    <p>Admins only</p>
  {:else}
    {#if message}<p role="alert">{message}</p>{/if}

    <h2>Members</h2>
    <ul>
      {#each users as u (u.id)}
        <li>
          <strong>{u.name}</strong>{u.isAdmin ? " (admin)" : ""}
          {#each roles as role (role)}
            <label>
              <input type="checkbox" checked={u.roles.includes(role)} onchange={(e) => toggle(u, role, e.currentTarget.checked)} />
              {role}
            </label>
          {/each}
        </li>
      {/each}
    </ul>

    <h2>Roles</h2>
    <form onsubmit={(e) => { e.preventDefault(); void defineRole(); }}>
      <input placeholder="New role" aria-label="New role" bind:value={newRole} />
      <button type="submit">Define role</button>
    </form>

    <h2>Invites</h2>
    <button type="button" onclick={makeInvite}>Create invite link</button>
    {#if invite}
      <p><input readonly value={invite} aria-label="Invite link" /> <button type="button" onclick={copy}>Copy</button></p>
    {/if}
  {/if}
</main>
