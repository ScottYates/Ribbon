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
    ynh_systemctl --service="$app" --action="start" --log_path="systemd" --wait_until="Listening at"
}
