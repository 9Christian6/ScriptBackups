use std::{fs, path::Path, process::Command};

pub fn send(config: &Path) -> Result<(), &'static str> {
    let url = fs::read_to_string(config)
        .map_err(|_| "Add the photo folder pair’s Sync link in the FolderSync setup file.")?;
    let url = url.trim();
    if !["https://www.tacit.dk", "https://tacit.dk"]
        .iter()
        .any(|host| {
            url.strip_prefix(host).is_some_and(|path| {
                path.starts_with("/app/foldersync/trigger?")
                    || path.starts_with("/app/foldersync/trigger/")
            })
        })
        || !url
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b":/?#[]@!$&()*+,;=%-._~".contains(&byte))
    {
        return Err("The FolderSync setup file needs the photo folder pair’s Sync link.");
    }

    // adb passes its arguments to an Android shell. Preserve the URL as one shell word.
    let command = format!(
        "am start -W -a android.intent.action.VIEW -d '{url}' -p dk.tacit.android.foldersync.lite"
    );
    let output = Command::new("timeout")
        .args(["15s", "adb", "-d", "shell", "-T", &command])
        .output()
        .map_err(|_| "Could not run ADB.")?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    if output.status.success() && stdout.lines().any(|line| line.trim() == "Status: ok") {
        Ok(())
    } else {
        Err("Could not reach FolderSync. Check the Pixel’s USB connection and ADB authorization.")
    }
}
