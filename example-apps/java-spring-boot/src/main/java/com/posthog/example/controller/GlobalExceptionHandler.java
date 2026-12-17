package com.posthog.example.controller;

import com.posthog.server.PostHogInterface;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpSession;
import org.springframework.http.HttpStatus;
import org.springframework.lang.Nullable;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.servlet.ModelAndView;

/**
 * Captures every exception a controller does not handle, in one place.
 *
 * <p>Spring catches controller exceptions and renders an error page, so they never reach the
 * JVM's uncaught exception handler. Exceptions that Spring maps to a 4xx response
 * ({@link ErrorResponse}, such as {@code ResponseStatusException} or a missing static
 * resource) are expected, so they are rethrown unchanged and Spring answers them as before.
 */
@ControllerAdvice
public class GlobalExceptionHandler {

    @Nullable
    private final PostHogInterface posthog;

    public GlobalExceptionHandler(@Nullable PostHogInterface posthog) {
        this.posthog = posthog;
    }

    @ExceptionHandler(Exception.class)
    public ModelAndView handleUnexpected(Exception e, HttpServletRequest request) throws Exception {
        if (e instanceof ErrorResponse errorResponse && errorResponse.getStatusCode().is4xxClientError()) {
            throw e;
        }
        if (posthog != null) {
            posthog.captureException(e, distinctId(request));
        }
        ModelAndView view = new ModelAndView("error");
        view.setStatus(HttpStatus.INTERNAL_SERVER_ERROR);
        return view;
    }

    /** The signed-in user's distinct id, or null so the exception is sent as a personless event. */
    @Nullable
    private static String distinctId(HttpServletRequest request) {
        HttpSession session = request.getSession(false);
        Object userId = session == null ? null : session.getAttribute("userId");
        return userId == null || userId.toString().isBlank() ? null : userId.toString().trim();
    }
}
