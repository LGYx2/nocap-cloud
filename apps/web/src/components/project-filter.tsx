import { useQuery } from "@tanstack/react-query";
import { projectsQuery } from "../queries";
import { selectClass } from "./ui";

/** Narrows a list of the whole server to one project. */
export function ProjectFilter({ onPick }: { onPick: (projectId: string) => void }) {
  const { data: projects = [] } = useQuery(projectsQuery);
  return (
    <select
      aria-label="Project"
      value=""
      onChange={(e) => onPick(e.target.value)}
      className={selectClass}
    >
      <option value="">All projects</option>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
}
