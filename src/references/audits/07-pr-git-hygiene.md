---
section: PR & Git Hygiene
vcodes: [V-BRANCH-02, V-GIT-01]
---
### PR & Git Hygiene
*   **PR Linkage (`V-GIT-01`)**: Verify the PR description contains `Closes #N` or `Fixes #N`.
    On a batch PR every group member needs its own `Closes #N` line (`V-GIT-01` per member), and the return carries `criteria[]` rows for each member (`reviewer-schemas.md`, `criteria` row).
*   **Branch Commits (`V-BRANCH-02`)**: Ensure all changes are isolated in the feature branch and no direct commits were pushed to protected branches.
