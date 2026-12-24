#!/bin/bash

# Copy the program. The package carries its own source, so nothing is downloaded.
ribbon_copy_source() {
    ynh_safe_rm "$install_dir/ribbon"
    ynh_safe_rm "$install_dir/extensions"
    cp -r ../server/ribbon ../server/extensions "$install_dir/"
    find "$install_dir" -name __pycache__ -type d -prune -exec rm -rf {} +
    chown -R "$app:www-data" "$install_dir"
    chmod -R u=rwX,g=rX,o= "$install_dir"
}

ribbon_add_service() {
    yunohost service add "$app" --description="Bookmark sync for Chrome and Firefox"
}

ribbon_start() {
    # The database must belong to the app, also if a root command created it.
    chown -R "$app:$app" "$data_dir"
    ynh_systemctl --service="$app" --action="start" --log_path="systemd" --wait_until="Listening at"

    # gunicorn listens before the program is loaded, so ask the program itself.
    for _ in $(seq 1 30); do
        if curl --silent --fail --max-time 5 --output /dev/null "http://127.0.0.1:$port/healthz"; then
            return 0
        fi
        sleep 1
    done
    journalctl --unit="$app" --no-pager --lines=40 >&2 || true
    ynh_die "$app does not answer. The log above shows why."
}
