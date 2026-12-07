#define _POSIX_C_SOURCE 200809L

#include <GL/glx.h>
#include <X11/Xatom.h>
#include <X11/Xutil.h>
#include <X11/extensions/Xfixes.h>
#include <X11/extensions/Xrandr.h>
#include <X11/extensions/shape.h>
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <poll.h>
#include <png.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <unistd.h>

struct rectangle {
	int x, y, width, height;
};

struct output {
	struct rectangle monitor, patch;
	double scale, source_x, source_y;
	Window window;
};

struct wallpaper {
	Display *display;
	Window root, base;
	XVisualInfo *visual;
	Colormap colormap;
	GLXContext gl;
	int randr_event;
	bool has_monitors;
	int width, height, image_width, image_height;
	struct rectangle changed;
	GLuint *textures;
	struct output *outputs;
	int output_count;
};

static volatile sig_atomic_t stopping;

static void stop(int signal_number) {
	(void)signal_number;
	stopping = 1;
}

static int64_t monotonic_ms(void) {
	struct timespec now;
	clock_gettime(CLOCK_MONOTONIC, &now);
	return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static int load_frames(struct wallpaper *wallpaper, int count, char **paths) {
	wallpaper->textures = calloc((size_t)count, sizeof(*wallpaper->textures));
	if (!wallpaper->textures) {
		perror("GPU wallpaper textures");
		return -1;
	}

	unsigned char *reference = NULL;
	int left = INT_MAX, top = INT_MAX, right = 0, bottom = 0;
	glGenTextures(count, wallpaper->textures);
	glPixelStorei(GL_UNPACK_ALIGNMENT, 1);
	for (int i = 0; i < count; ++i) {
		png_image image = {.version = PNG_IMAGE_VERSION};
		if (!png_image_begin_read_from_file(&image, paths[i])) {
			fprintf(stderr, "%s: %s\n", paths[i], image.message);
			png_image_free(&image);
			goto fail;
		}
		if (image.width > INT_MAX || image.height > INT_MAX ||
		    (i > 0 && (image.width != (unsigned)wallpaper->image_width ||
		               image.height != (unsigned)wallpaper->image_height))) {
			fprintf(stderr, "%s: wallpaper frames must have the same dimensions\n", paths[i]);
			png_image_free(&image);
			goto fail;
		}
		wallpaper->image_width = (int)image.width;
		wallpaper->image_height = (int)image.height;
		image.format = PNG_FORMAT_RGB;
		unsigned char *pixels = malloc(PNG_IMAGE_SIZE(image));
		if (!pixels || !png_image_finish_read(&image, NULL, pixels, 0, NULL)) {
			fprintf(stderr, "%s: cannot read wallpaper pixels: %s\n", paths[i], image.message);
			free(pixels);
			png_image_free(&image);
			goto fail;
		}
		png_image_free(&image);

		glBindTexture(GL_TEXTURE_2D, wallpaper->textures[i]);
		glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR);
		glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
		glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
		glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
		glTexImage2D(GL_TEXTURE_2D, 0, GL_RGB8, wallpaper->image_width,
		             wallpaper->image_height, 0, GL_RGB, GL_UNSIGNED_BYTE, pixels);

		if (i == 0) {
			reference = pixels;
			continue;
		}
		for (int y = 0; y < wallpaper->image_height; ++y) {
			for (int x = 0; x < wallpaper->image_width; ++x) {
				size_t offset = ((size_t)y * (size_t)wallpaper->image_width + (size_t)x) * 3;
				if (pixels[offset] != reference[offset] ||
				    pixels[offset + 1] != reference[offset + 1] ||
				    pixels[offset + 2] != reference[offset + 2]) {
					if (x < left) left = x;
					if (y < top) top = y;
					if (x >= right) right = x + 1;
					if (y >= bottom) bottom = y + 1;
				}
			}
		}
		free(pixels);
	}
	if (glGetError() != GL_NO_ERROR) {
		fprintf(stderr, "GPU wallpaper: failed to upload OpenGL textures\n");
		goto fail;
	}
	if (right > left && bottom > top) {
		// Include the neighboring texels used by linear filtering.
		wallpaper->changed = (struct rectangle){
		    left - 1, top - 1, right - left + 2, bottom - top + 2};
	}
	free(reference);
	return 0;

fail:
	free(reference);
	return -1;
}

static Window create_window(const struct wallpaper *wallpaper, struct rectangle rect) {
	Display *display = wallpaper->display;
	XSetWindowAttributes attributes = {
	    .colormap = wallpaper->colormap,
	    .border_pixel = 0,
	    .override_redirect = True,
	    .event_mask = ExposureMask,
	};
	Window window = XCreateWindow(display, wallpaper->root, rect.x, rect.y,
	                              (unsigned)rect.width, (unsigned)rect.height, 0,
	                              wallpaper->visual->depth, InputOutput,
	                              wallpaper->visual->visual,
	                              CWColormap | CWBorderPixel | CWOverrideRedirect | CWEventMask,
	                              &attributes);
	XClassHint class_hint = {.res_name = "gpu-wallpaper", .res_class = "GpuWallpaper"};
	XSetClassHint(display, window, &class_hint);
	XStoreName(display, window, "GPU Wallpaper");
	XWMHints hints = {.flags = InputHint, .input = False};
	XSetWMHints(display, window, &hints);

	Atom desktop = XInternAtom(display, "_NET_WM_WINDOW_TYPE_DESKTOP", False);
	XChangeProperty(display, window, XInternAtom(display, "_NET_WM_WINDOW_TYPE", False),
	                XA_ATOM, 32, PropModeReplace, (unsigned char *)&desktop, 1);
	unsigned long opacity = 0xffffffffUL;
	XChangeProperty(display, window, XInternAtom(display, "_NET_WM_WINDOW_OPACITY", False),
	                XA_CARDINAL, 32, PropModeReplace, (unsigned char *)&opacity, 1);
	unsigned long pid = (unsigned long)getpid();
	XChangeProperty(display, window, XInternAtom(display, "_NET_WM_PID", False),
	                XA_CARDINAL, 32, PropModeReplace, (unsigned char *)&pid, 1);

	XserverRegion empty = XFixesCreateRegion(display, NULL, 0);
	XFixesSetWindowShapeRegion(display, window, ShapeInput, 0, 0, empty);
	XFixesDestroyRegion(display, empty);
	return window;
}

static void draw_region(const struct wallpaper *wallpaper, const struct output *output,
                        struct rectangle region, int viewport_x, int viewport_y) {
	double left = output->source_x + (region.x - output->monitor.x) / output->scale;
	double top = output->source_y + (region.y - output->monitor.y) / output->scale;
	double u0 = left / wallpaper->image_width;
	double v0 = top / wallpaper->image_height;
	double u1 = (left + region.width / output->scale) / wallpaper->image_width;
	double v1 = (top + region.height / output->scale) / wallpaper->image_height;

	glViewport(viewport_x, viewport_y, region.width, region.height);
	glBegin(GL_QUADS);
	glTexCoord2d(u0, v1); glVertex2d(-1, -1);
	glTexCoord2d(u1, v1); glVertex2d(1, -1);
	glTexCoord2d(u1, v0); glVertex2d(1, 1);
	glTexCoord2d(u0, v0); glVertex2d(-1, 1);
	glEnd();
}

static bool draw_wallpaper(const struct wallpaper *wallpaper, int frame, bool draw_base) {
	if (draw_base) {
		if (!glXMakeCurrent(wallpaper->display, wallpaper->base, wallpaper->gl)) return false;
		glClear(GL_COLOR_BUFFER_BIT);
		glBindTexture(GL_TEXTURE_2D, wallpaper->textures[0]);
		for (int i = 0; i < wallpaper->output_count; ++i) {
			const struct output *output = &wallpaper->outputs[i];
			struct rectangle rect = output->monitor;
			draw_region(wallpaper, output, rect, rect.x, wallpaper->height - rect.y - rect.height);
		}
		glXSwapBuffers(wallpaper->display, wallpaper->base);
	}

	for (int i = 0; i < wallpaper->output_count; ++i) {
		const struct output *output = &wallpaper->outputs[i];
		if (!output->window) continue;
		if (!glXMakeCurrent(wallpaper->display, output->window, wallpaper->gl)) return false;
		glBindTexture(GL_TEXTURE_2D, wallpaper->textures[frame]);
		draw_region(wallpaper, output, output->patch, 0, 0);
		glXSwapBuffers(wallpaper->display, output->window);
	}
	return true;
}

static struct rectangle patch_bounds(const struct wallpaper *wallpaper, const struct output *output) {
	struct rectangle area = wallpaper->changed;
	if (area.width == 0 || area.height == 0) return (struct rectangle){0};

	int left = (int)fmax(0, floor((area.x - output->source_x) * output->scale));
	int top = (int)fmax(0, floor((area.y - output->source_y) * output->scale));
	int right = (int)fmin(output->monitor.width,
	                     ceil((area.x + area.width - output->source_x) * output->scale));
	int bottom = (int)fmin(output->monitor.height,
	                      ceil((area.y + area.height - output->source_y) * output->scale));
	return (struct rectangle){output->monitor.x + left, output->monitor.y + top,
	                          right - left, bottom - top};
}

static bool configure_outputs(struct wallpaper *wallpaper) {
	Display *display = wallpaper->display;
	XWindowAttributes root;
	if (!XGetWindowAttributes(display, wallpaper->root, &root)) return false;
	int count = 0;
	XRRMonitorInfo *monitors = wallpaper->has_monitors
	    ? XRRGetMonitors(display, wallpaper->root, True, &count)
	    : NULL;
	if (count <= 0) {
		if (monitors) XRRFreeMonitors(monitors);
		monitors = NULL;
		count = 1;
	}
	struct output *outputs = calloc((size_t)count, sizeof(*outputs));
	if (!outputs) {
		if (monitors) XRRFreeMonitors(monitors);
		return false;
	}

	if (!glXMakeCurrent(display, wallpaper->base, wallpaper->gl)) {
		if (monitors) XRRFreeMonitors(monitors);
		free(outputs);
		return false;
	}
	XGrabServer(display);
	for (int i = 0; i < wallpaper->output_count; ++i) {
		if (wallpaper->outputs[i].window) XDestroyWindow(display, wallpaper->outputs[i].window);
	}
	free(wallpaper->outputs);
	wallpaper->outputs = outputs;
	wallpaper->output_count = count;
	wallpaper->width = root.width;
	wallpaper->height = root.height;
	XMoveResizeWindow(display, wallpaper->base, 0, 0, (unsigned)root.width, (unsigned)root.height);
	XMapWindow(display, wallpaper->base);
	XLowerWindow(display, wallpaper->base);

	for (int i = 0; i < count; ++i) {
		struct output *output = &outputs[i];
		struct rectangle rect = monitors
		    ? (struct rectangle){monitors[i].x, monitors[i].y, monitors[i].width, monitors[i].height}
		    : (struct rectangle){0, 0, root.width, root.height};
		output->monitor = rect;
		output->scale = fmax((double)rect.width / wallpaper->image_width,
		                     (double)rect.height / wallpaper->image_height);
		output->source_x = (wallpaper->image_width - rect.width / output->scale) / 2;
		output->source_y = (wallpaper->image_height - rect.height / output->scale) / 2;
		output->patch = patch_bounds(wallpaper, output);
		if (output->patch.width <= 0 || output->patch.height <= 0) continue;

		output->window = create_window(wallpaper, output->patch);
		XMapWindow(display, output->window);
		XWindowChanges stacking = {.sibling = wallpaper->base, .stack_mode = Above};
		XConfigureWindow(display, output->window, CWSibling | CWStackMode, &stacking);
	}
	XUngrabServer(display);
	XFlush(display);
	if (monitors) XRRFreeMonitors(monitors);
	return true;
}

static int run_wallpaper(struct wallpaper *wallpaper, int frame_count, long interval) {
	struct pollfd x11 = {.fd = ConnectionNumber(wallpaper->display), .events = POLLIN};
	int frame = 0;
	int64_t next_frame = monotonic_ms() + interval;
	bool redraw_base = true;
	bool redraw_patch = true;
	while (!stopping) {
		bool reconfigure = false;
		while (XPending(wallpaper->display)) {
			XEvent event;
			XNextEvent(wallpaper->display, &event);
			if (event.type == Expose) {
				redraw_base |= event.xexpose.window == wallpaper->base;
				redraw_patch = true;
			} else if (event.type == ConfigureNotify &&
			           event.xconfigure.window == wallpaper->root) {
				reconfigure = true;
			} else if (wallpaper->randr_event >= 0 &&
			           (event.type == wallpaper->randr_event + RRScreenChangeNotify ||
			            event.type == wallpaper->randr_event + RRNotify)) {
				XRRUpdateConfiguration(&event);
				reconfigure = true;
			}
		}
		if (reconfigure) {
			if (!configure_outputs(wallpaper)) return -1;
			redraw_base = redraw_patch = true;
		}

		int64_t now = monotonic_ms();
		bool animated = wallpaper->changed.width > 0;
		if (animated && now >= next_frame) {
			int64_t elapsed_frames = (now - next_frame) / interval + 1;
			frame = (int)((frame + elapsed_frames) % frame_count);
			next_frame += elapsed_frames * interval;
			redraw_patch = true;
		}
		if (redraw_base || redraw_patch) {
			if (!draw_wallpaper(wallpaper, frame, redraw_base)) return -1;
			redraw_base = redraw_patch = false;
		}
		int64_t remaining = next_frame - monotonic_ms();
		int timeout = animated ? (int)(remaining > 0 ? remaining : 0) : 1000;
		if (poll(&x11, 1, timeout) < 0 && errno != EINTR) return -1;
		if (x11.revents & (POLLERR | POLLHUP | POLLNVAL)) return -1;
	}
	return 0;
}

int main(int argc, char **argv) {
	char *end;
	long interval = argc >= 3 ? strtol(argv[1], &end, 10) : 0;
	if (argc < 3 || *end != '\0' || interval <= 0 || interval > INT_MAX) {
		fprintf(stderr, "Usage: %s INTERVAL_MS FRAME.png [FRAME.png ...]\n", argv[0]);
		return EXIT_FAILURE;
	}
	struct sigaction action = {.sa_handler = stop};
	sigemptyset(&action.sa_mask);
	sigaction(SIGTERM, &action, NULL);
	sigaction(SIGINT, &action, NULL);

	struct wallpaper wallpaper = {.randr_event = -1};
	Display *display = wallpaper.display = XOpenDisplay(NULL);
	if (!display) {
		fprintf(stderr, "GPU wallpaper: cannot open the X11 display\n");
		return EXIT_FAILURE;
	}
	int screen = DefaultScreen(display);
	wallpaper.root = RootWindow(display, screen);
	int error_base, event_base;
	if (!XFixesQueryExtension(display, &event_base, &error_base)) {
		fprintf(stderr, "GPU wallpaper: XFixes is required for click-through windows\n");
		return EXIT_FAILURE;
	}
	int gl_attributes[] = {GLX_RGBA, GLX_RED_SIZE, 8, GLX_GREEN_SIZE, 8, GLX_BLUE_SIZE, 8,
	                       GLX_DOUBLEBUFFER, None};
	wallpaper.visual = glXChooseVisual(display, screen, gl_attributes);
	if (!wallpaper.visual) {
		fprintf(stderr, "GPU wallpaper: no double-buffered GLX visual\n");
		return EXIT_FAILURE;
	}
	wallpaper.gl = glXCreateContext(display, wallpaper.visual, NULL, True);
	if (!wallpaper.gl || !glXIsDirect(display, wallpaper.gl)) {
		fprintf(stderr, "GPU wallpaper: cannot create a direct GLX context\n");
		return EXIT_FAILURE;
	}
	wallpaper.colormap = XCreateColormap(display, wallpaper.root, wallpaper.visual->visual, AllocNone);
	wallpaper.base = create_window(&wallpaper, (struct rectangle){0, 0, 1, 1});
	if (!glXMakeCurrent(display, wallpaper.base, wallpaper.gl)) {
		fprintf(stderr, "GPU wallpaper: cannot activate the GLX context\n");
		return EXIT_FAILURE;
	}

	int count = argc - 2;
	if (load_frames(&wallpaper, count, argv + 2) != 0) return EXIT_FAILURE;
	glEnable(GL_TEXTURE_2D);
	glClearColor(0, 0, 0, 1);

	XSelectInput(display, wallpaper.root, StructureNotifyMask);
	if (XRRQueryExtension(display, &event_base, &error_base)) {
		wallpaper.randr_event = event_base;
		int major, minor;
		if (XRRQueryVersion(display, &major, &minor)) {
			wallpaper.has_monitors = major > 1 || (major == 1 && minor >= 5);
			XRRSelectInput(display, wallpaper.root,
			               RRScreenChangeNotifyMask | RRCrtcChangeNotifyMask | RROutputChangeNotifyMask);
		}
	}
	fprintf(stderr, "GPU wallpaper: %s\n", glGetString(GL_RENDERER));
	int result = configure_outputs(&wallpaper) ? run_wallpaper(&wallpaper, count, interval) : -1;
	if (result != 0) fprintf(stderr, "GPU wallpaper: rendering stopped unexpectedly\n");

	glDeleteTextures(count, wallpaper.textures);
	glXMakeCurrent(display, None, NULL);
	glXDestroyContext(display, wallpaper.gl);
	free(wallpaper.textures);
	free(wallpaper.outputs);
	XFree(wallpaper.visual);
	XCloseDisplay(display);
	return result == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
