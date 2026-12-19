# How the installer's window is laid out, for dmgbuild: see dmg-look.sh.
files = [(defines["app"], "Even inloggen.app")]  # noqa: F821
symlinks = {"Applications": "/Applications"}
background = defines["background"]  # noqa: F821
format = "UDZO"
window_rect = ((240, 160), (660, 400))
default_view = "icon-view"
show_status_bar = show_tab_view = show_toolbar = show_pathbar = show_sidebar = False
icon_size = 112
text_size = 13
icon_locations = {"Even inloggen.app": (180, 200), "Applications": (480, 200)}
